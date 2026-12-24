import { afterAll, describe, it } from "vite-plus/test";
import { compatibilityDate } from "./support/compat.ts";
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import type { DurableObjectNamespace, DurableObjectState } from "@cloudflare/workers-types";
import { isPanic } from "@d4ario0/stdx";
import { Clock } from "@d4ario0/stdx/async";
import * as Semaphore from "@d4ario0/stdx/semaphore";
import {
  SemaphoreBackendDurableObject,
  SemaphoreBackendError,
  SemaphoreDurableObject,
} from "@d4ario0/stdx/unstable/cloudflare";
import { bundleWorker } from "./support/bundle-worker.ts";

let miniflare: Promise<Miniflare> | undefined;
const namespace = async () => {
  const mf = await (miniflare ??= (async () => {
    const mf = new Miniflare(convertV4MiniflareOptions({
      modules: true,
      script: await bundleWorker(),
      compatibilityDate,
      durableObjects: { SEMAPHORES: { className: "SemaphoreDurableObject", useSQLite: true } },
    }));
    await mf.ready;
    return mf;
  })());
  return (await mf.getDurableObjectNamespace("SEMAPHORES")) as unknown as DurableObjectNamespace;
};
afterAll(async () => (await miniflare)?.dispose());

const fastPoll = { min: 5, max: 20 };
const semaphore = async (capacity: number, options: { name?: string; ttl?: number } = {}) =>
  Semaphore.make(capacity, {
    backend: SemaphoreBackendDurableObject(await namespace(), {
      name: options.name ?? crypto.randomUUID(),
      ttl: options.ttl ?? 30_000,
      poll: fastPoll,
    }),
  }).getOrThrow();

describe("SemaphoreBackendDurableObject (Miniflare)", () => {
  it("grants weighted permits up to capacity and frees them on release", async () => {
    const s = await semaphore(3);
    const two = (await Semaphore.tryAcquire(s, 2)).getOrThrow();
    assert.ok(two);
    assert.equal((await Semaphore.available(s)).getOrThrow(), 1);
    assert.equal((await Semaphore.tryAcquire(s, 2)).getOrThrow(), undefined);
    (await Semaphore.release(two)).getOrThrow();
    (await Semaphore.release(two)).getOrThrow(); // idempotent
    assert.equal((await Semaphore.available(s)).getOrThrow(), 3);
  });

  it("shares permits by name and keeps names apart", async () => {
    const name = crypto.randomUUID();
    const a = await semaphore(1, { name });
    const b = await semaphore(1, { name });
    const other = await semaphore(1);
    assert.ok((await Semaphore.tryAcquire(a)).getOrThrow());
    assert.equal((await Semaphore.tryAcquire(b)).getOrThrow(), undefined);
    assert.ok((await Semaphore.tryAcquire(other)).getOrThrow());
  });

  it("never runs more than capacity at once under withPermits", async () => {
    const s = await semaphore(3);
    let running = 0;
    let peak = 0;
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      Semaphore.withPermits(s, 1, async () => {
        peak = Math.max(peak, ++running);
        (await Clock.sleep(15)).getOrThrow();
        running--;
        return i;
      })));
    assert.deepEqual(results.map(result => result.getOrThrow()), [...Array(10).keys()]);
    assert.ok(peak <= 3, `peak ${peak}`);
    assert.equal((await Semaphore.available(s)).getOrThrow(), 3);
  });

  it("interrupts a waiting acquire when the signal aborts", async () => {
    const s = await semaphore(1);
    assert.ok((await Semaphore.tryAcquire(s)).getOrThrow());
    const controller = new AbortController();
    const waiting = Semaphore.acquire(s, 1, controller.signal);
    (await Clock.sleep(50)).getOrThrow();
    controller.abort();
    assert.ok((await waiting).errorOrNull() instanceof Semaphore.Interrupted);
  });

  it("reclaims permits whose lease expired without a release", async () => {
    const s = await semaphore(1, { ttl: 300 });
    assert.ok((await Semaphore.tryAcquire(s)).getOrThrow());
    assert.equal((await Semaphore.tryAcquire(s)).getOrThrow(), undefined);
    const waited = await Semaphore.acquire(s, 1, AbortSignal.timeout(2000));
    assert.ok(waited.ok, "acquire succeeds once the abandoned lease expires");
  });

  it("reports an unreachable object as SemaphoreBackendError", async () => {
    const broken = { idFromName: () => ({}), get: () => ({ fetch: async () => { throw new Error("network down"); } }) };
    const s = Semaphore.make(1, {
      backend: SemaphoreBackendDurableObject(broken as unknown as DurableObjectNamespace, { name: "x", ttl: 1000 }),
    }).getOrThrow();
    const result = await Semaphore.tryAcquire(s);
    assert.ok(result.errorOrNull() instanceof SemaphoreBackendError);
  });

  it("panics on an invalid TTL or poll range", async () => {
    const ns = await namespace();
    assert.throws(() => SemaphoreBackendDurableObject(ns, { name: "x", ttl: 0 }), isPanic);
    assert.throws(() => SemaphoreBackendDurableObject(ns, { name: "x", ttl: 1000, poll: { min: 10, max: 5 } }), isPanic);
  });
});

describe("SemaphoreDurableObject alarm", () => {
  /** The storage calls the class makes, over a Map. Workerd itself is covered by the miniflare tests. */
  function fakeState() {
    const data = new Map<string, unknown>();
    const alarms: number[] = [];
    const storage = {
      get: async (key: string) => structuredClone(data.get(key)),
      put: async (key: string, value: unknown) => void data.set(key, structuredClone(value)),
      setAlarm: async (at: number) => void alarms.push(at),
      deleteAll: async () => data.clear(),
    };
    return { data, alarms, state: { storage } as unknown as DurableObjectState };
  }
  const send = (object: SemaphoreDurableObject, body: object) =>
    object.fetch(new Request("https://semaphore.internal/", { method: "POST", body: JSON.stringify(body) }));

  it("arms the alarm at the earliest expiry and clears storage once every lease is gone", async () => {
    const { data, alarms, state } = fakeState();
    const object = new SemaphoreDurableObject(state, {});
    const first = await (await send(object, { op: "acquire", capacity: 3, count: 1, ttlMs: 60_000 })).json() as { lease: string };
    await send(object, { op: "acquire", capacity: 3, count: 1, ttlMs: 1_000 });
    assert.ok(alarms.at(-1)! <= Clock.now().epochMilliseconds + 1_000);

    const leases = data.get("leases") as Record<string, { expiresAt: number }>;
    for (const lease of Object.values(leases)) if (lease.expiresAt < Clock.now().epochMilliseconds + 5_000) lease.expiresAt = Clock.now().epochMilliseconds - 1;
    await object.alarm();
    assert.equal(Object.keys(data.get("leases") as object).length, 1);
    assert.ok(alarms.at(-1)! > Clock.now().epochMilliseconds + 50_000);

    await send(object, { op: "release", id: first.lease });
    assert.equal(data.size, 0);
  });

  it("rejects malformed calls", async () => {
    const object = new SemaphoreDurableObject(fakeState().state, {});
    assert.equal((await send(object, { op: "acquire", capacity: 1, count: 0, ttlMs: 1 })).status, 400);
    assert.equal((await send(object, { op: "steal" })).status, 400);
  });
});
