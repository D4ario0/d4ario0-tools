import { afterAll, beforeAll, describe, it } from "vite-plus/test";
import { compatibilityDate } from "./support/compat.ts";
import { Clock } from "@d4ario0/stdx/Async";
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import type { KVNamespace } from "@cloudflare/workers-types";
import { isPanic } from "@d4ario0/stdx";
import { KeyValueStore, MemoryAdapter, NotPresentError, type KeyValueStoreArgs } from "@d4ario0/stdx/Unstable";
import { KeyValueAdapterLocalStorage } from "@d4ario0/stdx/Unstable/Runtime/Browser";
import { KeyValueAdapterWorkersKV } from "@d4ario0/stdx/Unstable/Runtime/Cloudflare";
import { MemoryStorage } from "./support/web-storage.ts";

type Setup = () => Promise<{ args: KeyValueStoreArgs; dispose?: () => Promise<void> }>;

/** The behavior every key-value adapter must have to back `KeyValueStore.make`. */
function kvContract(name: string, setup: Setup, options: { ttl: number }) {
  describe(`KeyValueStore over ${name}`, () => {
    let store: KeyValueStore<string, KeyValueStoreArgs>;
    let args: KeyValueStoreArgs;
    let dispose: (() => Promise<void>) | undefined;
    // Stores may share a namespace across tests, so every test works under its own key prefix.
    const prefix = () => `contract:${crypto.randomUUID()}:`;

    beforeAll(async () => {
      const ready = await setup();
      args = ready.args;
      store = KeyValueStore.make(name, args);
      dispose = ready.dispose;
    });
    afterAll(async () => dispose?.());

    it("sets, replaces and reads values", async () => {
      const key = `${prefix()}a`;
      (await store.set(key, "1")).getOrThrow();
      assert.equal((await store.get(key)).getOrThrow(), "1");
      (await store.set(key, "2")).getOrThrow();
      assert.equal((await store.get(key)).getOrThrow(), "2");
    });

    it("keeps empty and non-ASCII values intact", async () => {
      const p = prefix();
      (await store.set(`${p}empty`, "")).getOrThrow();
      (await store.set(`${p}text`, "héllo 🌍 {\"json\":true}")).getOrThrow();
      assert.equal((await store.get(`${p}empty`)).getOrThrow(), "");
      assert.equal((await store.get(`${p}text`)).getOrThrow(), "héllo 🌍 {\"json\":true}");
    });

    it("fails with NotPresentError for a missing key", async () => {
      const result = await store.get(`${prefix()}missing`);
      assert.ok(!result.ok && result.error instanceof NotPresentError);
    });

    it("deletes, and deleting a missing key succeeds", async () => {
      const key = `${prefix()}a`;
      (await store.set(key, "1")).getOrThrow();
      (await store.delete(key)).getOrThrow();
      (await store.delete(key)).getOrThrow();
      assert.ok(!(await store.get(key)).ok);
    });

    it("lists keys", async () => {
      const p = prefix();
      for (const key of ["a", "b", "c"]) (await store.set(p + key, key)).getOrThrow();
      (await store.delete(`${p}b`)).getOrThrow();
      const keys = (await store.listKeys()).getOrThrow().filter(key => key.startsWith(p));
      assert.deepEqual([...keys].sort(), [`${p}a`, `${p}c`]);
    });

    it("accepts a TTL the backend supports", async () => {
      const key = `${prefix()}ttl`;
      (await store.set(key, "1", options.ttl)).getOrThrow();
      assert.equal((await store.get(key)).getOrThrow(), "1");
    });

    it("take reads and removes, when the adapter provides it", async ({ skip }) => {
      if (!args.take) return skip();
      const key = `${prefix()}a`;
      const taking = store as KeyValueStore<string, Required<KeyValueStoreArgs>>;
      (await store.set(key, "1")).getOrThrow();
      assert.equal((await taking.take(key)).getOrThrow(), "1");
      assert.ok(!(await taking.take(key)).ok);
    });

    it("setIfAbsent keeps the first value, when the adapter provides it", async ({ skip }) => {
      if (!args.setIfAbsent) return skip();
      const key = `${prefix()}a`;
      const guarded = store as KeyValueStore<string, Required<KeyValueStoreArgs>>;
      assert.equal((await guarded.setIfAbsent(key, "1")).getOrThrow(), true);
      assert.equal((await guarded.setIfAbsent(key, "2")).getOrThrow(), false);
      assert.equal((await store.get(key)).getOrThrow(), "1");
    });
  });
}

kvContract("MemoryAdapter", async () => ({ args: MemoryAdapter() }), { ttl: 1 });
kvContract("KeyValueAdapterLocalStorage", async () => ({ args: KeyValueAdapterLocalStorage("kv:", { storage: new MemoryStorage() }) }), { ttl: 1 });

// Miniflare simulates Workers KV locally, without the global propagation delay.
let miniflare: Promise<Miniflare> | undefined;
const local = () =>
  (miniflare ??= (async () => {
    const mf = new Miniflare(convertV4MiniflareOptions({
      modules: true,
      script: "export default { fetch: () => new Response('ok') }",
      compatibilityDate,
      kvNamespaces: ["KV"],
    }));
    await mf.ready;
    return mf;
  })());
const namespace = async () => (await (await local()).getKVNamespace("KV")) as unknown as KVNamespace;
afterAll(async () => (await miniflare)?.dispose());

kvContract("KeyValueAdapterWorkersKV (Miniflare)", async () => ({ args: KeyValueAdapterWorkersKV(await namespace()) }), { ttl: 60 });
kvContract("KeyValueAdapterWorkersKV with a prefix (Miniflare)", async () => ({ args: KeyValueAdapterWorkersKV(await namespace(), { prefix: "app:" }) }), { ttl: 60 });

describe("KeyValueAdapterLocalStorage specifics", () => {
  it("expires entries by TTL on read and list", async () => {
    const clock = Clock.manual();
    const storage = new MemoryStorage();
    const store = KeyValueStore.make("Local", KeyValueAdapterLocalStorage("kv:", { storage, clock }));
    (await store.set("a", "1", 10)).getOrThrow();
    (await store.set("b", "2")).getOrThrow();
    clock.advance(9_999).getOrThrow();
    assert.equal((await store.get("a")).getOrThrow(), "1");
    clock.advance(1).getOrThrow();
    assert.ok(!(await store.get("a")).ok);
    assert.deepEqual((await store.listKeys()).getOrThrow(), ["b"]);
    assert.equal(storage.getItem("kv:a"), null);
    assert.equal((await store.setIfAbsent("a", "3")).getOrThrow(), true);
  });

  it("isolates prefixes and rejects values it did not write", async () => {
    const storage = new MemoryStorage();
    storage.setItem("theme", "dark");
    storage.setItem("kv:foreign", "plain text");
    const a = KeyValueStore.make("A", KeyValueAdapterLocalStorage("a:", { storage }));
    const b = KeyValueStore.make("B", KeyValueAdapterLocalStorage("b:", { storage }));
    (await a.set("k", "from a")).getOrThrow();
    (await b.set("k", "from b")).getOrThrow();
    assert.equal((await a.get("k")).getOrThrow(), "from a");
    assert.deepEqual((await b.listKeys()).getOrThrow(), ["k"]);
    assert.equal(storage.getItem("theme"), "dark");

    const kv = KeyValueStore.make("Kv", KeyValueAdapterLocalStorage("kv:", { storage }));
    const foreign = await kv.get("foreign");
    assert.ok(!foreign.ok && !(foreign.error instanceof NotPresentError));
    assert.match(String(foreign.error), /not written by KeyValueAdapterLocalStorage/);
  });

  it("surfaces quota errors as failures", async () => {
    const storage = new MemoryStorage();
    storage.setItem = () => { throw new DOMException("full", "QuotaExceededError"); };
    const store = KeyValueStore.make("Full", KeyValueAdapterLocalStorage("kv:", { storage }));
    const result = await store.set("a", "1");
    assert.ok(!result.ok && (result.error as DOMException).name === "QuotaExceededError");
  });

  it("panics on an empty prefix or a missing Storage", () => {
    assert.throws(() => KeyValueAdapterLocalStorage("", { storage: new MemoryStorage() }), isPanic);
    if (!("localStorage" in globalThis)) assert.throws(() => KeyValueAdapterLocalStorage("kv:"), isPanic);
  });
});

describe("KeyValueAdapterWorkersKV specifics", () => {
  it("rejects TTLs under 60 seconds and has no take or setIfAbsent", async () => {
    const args = KeyValueAdapterWorkersKV(await namespace());
    const store = KeyValueStore.make("Kv", args);
    const result = await store.set("short", "1", 59);
    assert.ok(!result.ok && /at least 60 seconds/.test(String(result.error)));
    assert.equal("take" in args || "setIfAbsent" in args, false);
  });

  it("lists past one page and only within its prefix", async () => {
    const kv = await namespace();
    const paged = KeyValueStore.make("Paged", KeyValueAdapterWorkersKV(kv, { prefix: "paged:" }));
    await Promise.all(Array.from({ length: 1005 }, (_, i) => paged.set(`k${i}`, "v")));
    (await KeyValueStore.make("Other", KeyValueAdapterWorkersKV(kv, { prefix: "other:" })).set("x", "1")).getOrThrow();
    const keys = (await paged.listKeys()).getOrThrow();
    assert.equal(keys.length, 1005);
    assert.ok(keys.every(key => /^k\d+$/.test(key)));
    // 1,005 writes through workerd: ~2 s alone, past the 5 s default on a loaded CI runner.
  }, 30_000);
});
