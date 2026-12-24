import { afterAll, beforeAll, beforeEach, describe, it } from "vite-plus/test";
import { compatibilityDate } from "./support/compat.ts";
import { Clock } from "@d4ario0/stdx/async";
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import type { DurableObjectNamespace, DurableObjectState, RateLimit } from "@cloudflare/workers-types";
import { MemoryRateLimitAdapter, RateLimiter, type RateLimiterArgs } from "@d4ario0/stdx/unstable";
import { RateLimitAdapterDurableObject, RateLimitAdapterWorkers, RateLimitDurableObject } from "@d4ario0/stdx/unstable/cloudflare";
import { bundleWorker } from "./support/bundle-worker.ts";

type Setup = () => Promise<{ args: RateLimiterArgs; dispose?: () => Promise<void>; ready?: () => Promise<void> }>;

/** What every adapter must do: allow up to the limit, then deny, per key, without charging denied calls. */
function rateLimiterContract(name: string, setup: Setup) {
  describe(`RateLimiter over ${name}`, () => {
    let limiter: RateLimiter;
    let dispose: (() => Promise<void>) | undefined;
    let waitUntilReady: (() => Promise<void>) | undefined;
    const key = () => `contract:${crypto.randomUUID()}`;

    beforeAll(async () => {
      const ready = await setup();
      limiter = RateLimiter.make(name, ready.args);
      dispose = ready.dispose;
      waitUntilReady = ready.ready;
    });
    afterAll(async () => dispose?.());
    beforeEach(async () => waitUntilReady?.());

    it("allows up to the limit and then denies", async () => {
      const k = key();
      const results = [];
      for (let i = 0; i < 4; i++) results.push((await limiter.allow(k)).getOrThrow());
      assert.deepEqual(results, [true, true, false, false]);
    });

    it("counts each key separately", async () => {
      const [a, b] = [key(), key()];
      for (let i = 0; i < 3; i++) await limiter.allow(a);
      assert.equal((await limiter.allow(a)).getOrThrow(), false);
      assert.equal((await limiter.allow(b)).getOrThrow(), true);
    });

    it("charges a weighted call its cost", async () => {
      const k = key();
      assert.equal((await limiter.allow(k, { cost: 2 })).getOrThrow(), true);
      assert.equal((await limiter.allow(k)).getOrThrow(), false);
    });
  });
}

// Both adapters are declared with limit 2 per 10 seconds, the smallest period Cloudflare allows.
rateLimiterContract("MemoryRateLimitAdapter", async () => ({
  args: MemoryRateLimitAdapter({ limit: 2, windowSeconds: 10 }),
}));

// One miniflare instance for every Cloudflare adapter: the rate limiting binding and the Durable
// Object, loaded from the bundled test Worker. Limit 2 per 10 seconds, the smallest period
// Cloudflare's binding allows.
let miniflare: Promise<Miniflare> | undefined;
const local = () =>
  (miniflare ??= (async () => {
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: await bundleWorker(),
        compatibilityDate,
        ratelimits: { LIMITER: { namespace_id: "1001", simple: { limit: 2, period: 10 } } },
        durableObjects: { RATE_LIMITS: { className: "RateLimitDurableObject", useSQLite: true } },
      }),
    );
    await mf.ready;
    return mf;
  })());
const rateLimits = async () =>
  (await (await local()).getDurableObjectNamespace("RATE_LIMITS")) as unknown as DurableObjectNamespace;
afterAll(async () => (await miniflare)?.dispose());

rateLimiterContract("RateLimitAdapterWorkers (Miniflare)", async () => {
  const { LIMITER } = (await (await local()).getBindings()) as { LIMITER: RateLimit };
  // The binding enforces the limit configured above. These numbers only describe it.
  return {
    args: RateLimitAdapterWorkers(LIMITER, { limit: 2, windowSeconds: 10 }),
    // Miniflare aligns windows to the wall clock, so a test that starts near the end of one could
    // straddle two and see its count reset. Our own adapters open a window at a key's first call.
    ready: async () => {
      const left = 10_000 - (Clock.now().epochMilliseconds % 10_000);
      if (left < 3_000) (await Clock.sleep(left + 10)).getOrThrow();
    },
  };
});

rateLimiterContract("RateLimitAdapterDurableObject (Miniflare)", async () => ({
  args: RateLimitAdapterDurableObject(await rateLimits(), { limit: 2, windowSeconds: 10 }),
}));

describe("RateLimitAdapterDurableObject specifics", () => {
  it("keeps prefixes apart within one namespace", async () => {
    const namespace = await rateLimits();
    const login = RateLimiter.make("Login", RateLimitAdapterDurableObject(namespace, { limit: 1, windowSeconds: 10, prefix: "login:" }));
    const search = RateLimiter.make("Search", RateLimitAdapterDurableObject(namespace, { limit: 1, windowSeconds: 10, prefix: "search:" }));
    const key = crypto.randomUUID();
    assert.equal((await login.allow(key)).getOrThrow(), true);
    assert.equal((await login.allow(key)).getOrThrow(), false);
    assert.equal((await search.allow(key)).getOrThrow(), true);
  });

  it("does not charge denied calls and opens a new window when the old one ends", async () => {
    const limiter = RateLimiter.make("Short", RateLimitAdapterDurableObject(await rateLimits(), { limit: 2, windowSeconds: 1 }));
    const key = crypto.randomUUID();
    assert.equal((await limiter.allow(key, { cost: 3 })).getOrThrow(), false);
    assert.equal((await limiter.allow(key, { cost: 2 })).getOrThrow(), true);
    assert.equal((await limiter.allow(key)).getOrThrow(), false);
    (await Clock.sleep(1100)).getOrThrow();
    assert.equal((await limiter.allow(key, { cost: 2 })).getOrThrow(), true);
  });

  it("admits exactly the limit under concurrent calls", async () => {
    const limiter = RateLimiter.make("Burst", RateLimitAdapterDurableObject(await rateLimits(), { limit: 5, windowSeconds: 10 }));
    const key = crypto.randomUUID();
    const results = await Promise.all(Array.from({ length: 20 }, () => limiter.allow(key)));
    assert.equal(results.filter(result => result.getOrThrow()).length, 5);
  });

  it("rejects malformed requests to the object", async () => {
    const namespace = await rateLimits();
    const stub = namespace.get(namespace.idFromName(crypto.randomUUID()));
    const response = await stub.fetch("https://rate-limit.internal/allow", { method: "POST", body: '{"cost":0,"limit":1,"windowSeconds":1}' });
    assert.equal(response.status, 400);
  });
});

describe("RateLimitDurableObject alarm", () => {
  /** The storage calls the class makes, over a Map. Workerd itself is covered by the miniflare tests. */
  function fakeState() {
    const data = new Map<string, unknown>();
    const alarms: number[] = [];
    const storage = {
      get: async (key: string) => data.get(key),
      put: async (key: string, value: unknown) => void data.set(key, structuredClone(value)),
      setAlarm: async (at: number) => void alarms.push(at),
      deleteAll: async () => data.clear(),
    };
    return { data, alarms, state: { storage } as unknown as DurableObjectState };
  }
  const allow = (object: RateLimitDurableObject, body: object) =>
    object.fetch(new Request("https://rate-limit.internal/allow", { method: "POST", body: JSON.stringify(body) }));

  it("schedules cleanup at the window end and deletes the window when it fires", async () => {
    const { data, alarms, state } = fakeState();
    const object = new RateLimitDurableObject(state, {});
    const before = Clock.now().epochMilliseconds;
    await allow(object, { cost: 1, limit: 2, windowSeconds: 1 });
    assert.equal(alarms.length, 1);
    assert.ok(alarms[0]! >= before + 1000 && alarms[0]! <= Clock.now().epochMilliseconds + 1000);

    // Too early (a window that is still open): reschedule, keep the count.
    await object.alarm();
    assert.equal(data.size, 1);
    assert.equal(alarms.length, 2);

    (data.get("window") as { resetAt: number }).resetAt = Clock.now().epochMilliseconds - 1;
    await object.alarm();
    assert.equal(data.size, 0);
  });
});
