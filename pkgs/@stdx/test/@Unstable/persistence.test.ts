import { test } from "vite-plus/test";
import { Clock } from "@d4ario0/stdx/Async";
import { DateTime, Temporal } from "@d4ario0/stdx";
import * as v from "valibot";
import assert from "node:assert/strict";
import {
  CacheLoadError,
  CacheStoreError,
  DuplicateKeyError,
  KeyRegistry,
  InvalidTtlError,
  KeyValueStore,
  NotPresentError,
  BlobStorage,
  MemoryBlobAdapter,
  MemoryAdapter,
  InvalidCostError,
  MemoryRateLimitAdapter,
  RateLimiter,
  SingleFlight,
  TupleKeyring,
  TypedCache,
  cacheAside,
  defineKey,
  jsonCodec,
  schemaCodec,
  parseKey,
  serializeKey,
  type KeySpec,
} from "@d4ario0/stdx/Unstable";

const memory = () => KeyValueStore.make("Memory", MemoryAdapter());
const manualAt = (ms: number) => Clock.manual(Temporal.Instant.fromEpochMilliseconds(ms));

test("an adapter with only the required callbacks works with cacheAside", async () => {
  const map = new Map<string, string>();
  const store = KeyValueStore.make("Secondary", {
    get: async key => map.get(key) ?? null,
    set: async (key, value) => void map.set(key, value),
    delete: async key => void map.delete(key),
    listKeys: async () => [...map.keys()],
  });
  const first = await cacheAside(store, "k", async () => "v");
  assert.equal(first.ok && first.value, "v");
  assert.equal(map.get("k"), '"v"');
  await store.delete("k");
  const missing = await store.get("k");
  assert.ok(!missing.ok && missing.error instanceof NotPresentError);
  if (false) {
    // @ts-expect-error the adapter did not provide take
    store.take("k");
    // @ts-expect-error the adapter did not provide setIfAbsent
    store.setIfAbsent("k", "v");
  }
});

test("MemoryAdapter expires entries by TTL", async () => {
  const clock = Clock.manual();
  const store = KeyValueStore.make("Memory", MemoryAdapter({ clock }));
  await store.set("a", "1", 10);
  clock.advance(9_999).getOrThrow();
  assert.equal((await store.get("a")).getOrThrow(), "1");
  clock.advance(1).getOrThrow();
  const expired = await store.get("a");
  assert.ok(!expired.ok && expired.error instanceof NotPresentError);
  assert.deepEqual((await store.listKeys()).getOrThrow(), []);
});

test("take removes the entry and setIfAbsent writes once", async () => {
  const store = memory();
  assert.equal((await store.setIfAbsent("a", "1")).getOrThrow(), true);
  assert.equal((await store.setIfAbsent("a", "2")).getOrThrow(), false);
  assert.equal((await store.take("a")).getOrThrow(), "1");
  assert.ok(!(await store.take("a")).ok);
});

test("a non-integer ttl fails with InvalidTtlError before reaching the adapter", async () => {
  const store = memory();
  for (const result of [await store.set("a", "1", 1.5), await store.setIfAbsent("a", "1", Number.NaN)]) {
    assert.ok(!result.ok && result.error instanceof InvalidTtlError);
  }
  assert.ok(!(await store.get("a")).ok);
});

test("get validates the stored string with a schema", async () => {
  const store = memory();
  await store.set("n", '{"id":1}');
  const parsed = await store.get("n", v.pipe(v.string(), v.parseJson(), v.object({ id: v.number() })));
  assert.deepEqual(parsed.getOrThrow(), { id: 1 });
  const invalid = await store.get("n", v.number());
  assert.ok(!invalid.ok && (invalid.error as { _tag?: string })._tag === "SchemaError");
});

test("tuple keys escape each segment", () => {
  assert.equal(serializeKey(["ns", "name", "a:b"]), "ns:name:a%3Ab");
  assert.notEqual(serializeKey(["ns", "name", "a:b"]), serializeKey(["ns", "name", "a", "b"]));
  assert.equal(serializeKey(["ns", "name", "a/b"]), "ns:name:a%2Fb");
  assert.equal(serializeKey(["ns", "name", ""]), "ns:name:");
  assert.notEqual(serializeKey(["ns", "name", ""]), serializeKey(["ns", "name"]));
  assert.equal(serializeKey(["ns", "name", "", ""]), "ns:name::");
  assert.deepEqual(parseKey(serializeKey(["n:s", "x", "a:b", "", "%"])), ["n:s", "x", "a:b", "", "%"]);

  const user = defineKey<[id: string], { name: string }>({ namespace: "user", name: "profile", ttlSeconds: 30 });
  assert.equal(user.template, "user:profile");
  assert.equal(user.name, "profile");
  assert.deepEqual(user("1:2"), { key: "user:profile:1%3A2", tuple: ["user", "profile", "1:2"], ttlSeconds: 30 });
});

test("cacheAside miss then hit, forwarding TTL and observer calls", async () => {
  const ttls: (number | undefined)[] = [];
  const adapter = MemoryAdapter();
  const set = adapter.set;
  adapter.set = async (key, value, ttl) => {
    ttls.push(ttl);
    return set(key, value, ttl);
  };
  const store = KeyValueStore.make("Spy", adapter);
  const events: string[] = [];
  const observer = {
    onHit: (k: string) => events.push(`hit:${k}`),
    onMiss: (k: string, reason: string) => events.push(`miss:${k}:${reason}`),
    onSet: (k: string, ttl?: number) => events.push(`set:${k}:${ttl}`),
  };
  const key = defineKey<[string], number>({ namespace: "n", name: "v", ttlSeconds: 60 })("1");
  let loads = 0;
  const load = async () => ++loads;

  assert.deepEqual(await cacheAside(store, key, load, { observer }), (await cacheAside(store, key, load)));
  const hit = await cacheAside(store, key, load, { observer });
  assert.equal(hit.ok && hit.value, 1);
  assert.equal(loads, 1);
  assert.deepEqual(events, ["miss:n:v:1:absent", "set:n:v:1:60", "hit:n:v:1"]);

  await cacheAside(store, "raw", load, { ttlSeconds: 5 });
  assert.deepEqual(ttls, [60, 5]);
});

test("cacheAside reports typed store and loader failures", async () => {
  const broken = MemoryAdapter();
  broken.get = async () => {
    throw new Error("down");
  };
  const read = await cacheAside(KeyValueStore.make("Broken", broken), "k", async () => 1);
  assert.ok(!read.ok && read.error instanceof CacheStoreError && read.error.operation === "get");

  const loaded = await cacheAside(memory(), "k", async () => {
    throw new Error("nope");
  });
  assert.ok(!loaded.ok && loaded.error instanceof CacheLoadError);
});

test("cacheAside returns the value when the write fails", async () => {
  const readOnly = MemoryAdapter();
  readOnly.set = async () => {
    throw new Error("read only");
  };
  const errors: CacheStoreError[] = [];
  const result = await cacheAside(KeyValueStore.make("ReadOnly", readOnly), "k", async () => 7, { observer: { onSetError: e => errors.push(e) } });
  assert.equal(result.ok && result.value, 7);
  assert.equal(errors[0]?.operation, "set");
});

test("SingleFlight coalesces concurrent misses", async () => {
  const store = memory();
  const singleFlight = new SingleFlight();
  let loads = 0;
  const load = async () => {
    loads++;
    (await Clock.sleep(5)).getOrThrow();
    return "v";
  };
  const results = await Promise.all([1, 2, 3].map(() => cacheAside(store, "k", load, { singleFlight })));
  assert.equal(loads, 1);
  assert.ok(results.every(r => r.ok && r.value === "v"));
});

const Instant = v.pipe(v.string(), v.transform(iso => DateTime.parseInstant(iso).getOrThrow()));

test("schemaCodec revives Temporal instants and leaves other ISO strings alone", async () => {
  const codec = schemaCodec(v.object({ at: Instant, label: v.string() }));
  const store = memory();
  const value = { at: Temporal.Instant.from("2024-01-02T03:04:05Z"), label: "2024-01-02T03:04:05Z" };
  await cacheAside(store, "k", async () => value, { codec });
  assert.equal((await store.get("k")).getOrThrow(), '{"at":"2024-01-02T03:04:05Z","label":"2024-01-02T03:04:05Z"}');
  const hit = await cacheAside(store, "k", async () => assert.fail("should hit"), { codec });
  assert.ok(hit.ok);
  assert.ok(hit.value.at instanceof Temporal.Instant);
  assert.ok(hit.value.at.equals(value.at));
  assert.equal(hit.value.label, value.label);

  // jsonCodec does not revive.
  const plain = jsonCodec.decode(jsonCodec.encode(value));
  assert.ok(plain.ok && typeof plain.value.at === "string");
});

test("entries that fail the schema or JSON parsing reload as misses", async () => {
  const store = memory();
  await store.set("stale", JSON.stringify({ at: "not a date" }));
  await store.set("broken", "{");
  const codec = schemaCodec(v.object({ at: Instant }));
  const reasons: string[] = [];
  const observer = { onMiss: (_: string, reason: string) => reasons.push(reason) };
  const fresh = { at: Temporal.Instant.fromEpochMilliseconds(0) };
  for (const key of ["stale", "broken"]) {
    const result = await cacheAside(store, key, async () => fresh, { codec, observer });
    assert.ok(result.ok && result.value === fresh);
  }
  assert.deepEqual(reasons, ["decode", "decode"]);
});

test("TupleKeyring and TypedCache apply group TTLs", async () => {
  type Specs = KeySpec<["user", "profile", id: string], { name: string }> | KeySpec<["user", "seen", id: string], Temporal.Instant>;
  const keys = new TupleKeyring<Specs>({ "user:profile": 300, "user:seen": 60 });
  assert.deepEqual(keys.key(["user", "seen", "a:b"]), {
    key: "user:seen:a%3Ab",
    tuple: ["user", "seen", "a:b"],
    ttlSeconds: 60,
  });

  assert.equal("ttlSeconds" in new TupleKeyring<Specs>({ "user:seen": 60 }).key(["user", "profile", "1"]), false);
  assert.equal("ttlSeconds" in new TupleKeyring<Specs>().key(["user", "seen", "1"]), false);

  const cache = new TypedCache<Specs>({ store: memory(), keys });
  const first = await cache.get(["user", "profile", "1"], async () => ({ name: "Ada" }));
  assert.equal(first.ok && first.value.name, "Ada");
  assert.ok((await cache.invalidate(["user", "profile", "1"])).ok);
  const reloaded = await cache.get(["user", "profile", "1"], async () => ({ name: "Grace" }));
  assert.equal(reloaded.ok && reloaded.value.name, "Grace");
});

test("KeyRegistry rejects duplicate templates", () => {
  const registry = new KeyRegistry();
  assert.ok(registry.define<[string], number>({ namespace: "a", name: "b", ttlSeconds: 1 }).ok);
  const dup = registry.define<[string], number>({ namespace: "a", name: "b" });
  assert.ok(!dup.ok && dup.error instanceof DuplicateKeyError && dup.error.template === "a:b");
  assert.deepEqual([...registry.entries()], [["a:b", 1]]);
});

test("MemoryBlobAdapter stores copies and pages by key", async () => {
  const blobs = BlobStorage.make("Blobs", MemoryBlobAdapter({ clock: manualAt(5) }));
  const body = new Uint8Array([1, 2, 3]);
  await blobs.put("a/1", body, {
    contentType: "text/plain",
    contentLanguage: "en",
    contentDisposition: "attachment",
    contentEncoding: "gzip",
    cacheControl: "max-age=60",
    expires: 1_000,
    metadata: { m: "1" },
  });
  body[0] = 9;
  await blobs.put("a/2", new Uint8Array());
  await blobs.put("b/1", new Uint8Array());
  assert.deepEqual([...(await blobs.get("a/1")).getOrThrow().body], [1, 2, 3]);
  const head = (await blobs.head("a/1")).getOrThrow();
  assert.deepEqual(head, {
    key: "a/1",
    size: 3,
    contentType: "text/plain",
    contentLanguage: "en",
    contentDisposition: "attachment",
    contentEncoding: "gzip",
    cacheControl: "max-age=60",
    expires: 1_000,
    metadata: { m: "1" },
    uploadedAt: 5,
    etag: head.etag,
  });
  const other = (await blobs.head("a/2")).getOrThrow();
  assert.equal(typeof head.etag, "string");
  assert.ok(!("contentType" in other));
  assert.notEqual(head.etag, other.etag);
  assert.equal((await blobs.exists("a/1")).getOrThrow(), true);

  const page1 = (await blobs.list({ prefix: "a/", limit: 1 })).getOrThrow();
  assert.deepEqual(page1.objects.map(o => o.key), ["a/1"]);
  const page2 = (await blobs.list({ prefix: "a/", limit: 1, cursor: page1.cursor! })).getOrThrow();
  assert.deepEqual(page2.objects.map(o => o.key), ["a/2"]);
  assert.equal(page2.cursor, undefined);
  await blobs.delete("a/1");
  assert.equal((await blobs.exists("a/1")).getOrThrow(), false);
  const missing = await blobs.get("a/1");
  assert.ok(!missing.ok && missing.error instanceof NotPresentError);
});

test("blob list groups keys by delimiter and pages across prefixes", async () => {
  const blobs = BlobStorage.make("Blobs", MemoryBlobAdapter());
  for (const key of ["a-1", "a/1", "a/2", "b", "c/d/1", "c/e"]) await blobs.put(key, new Uint8Array([1]));

  const root = (await blobs.list({ delimiter: "/" })).getOrThrow();
  assert.deepEqual(root.objects.map(o => o.key), ["a-1", "b"]);
  assert.deepEqual(root.prefixes, ["a/", "c/"]);
  assert.ok(!("metadata" in root.objects[0]!));

  const nested = (await blobs.list({ prefix: "c/", delimiter: "/" })).getOrThrow();
  assert.deepEqual(nested.objects.map(o => o.key), ["c/e"]);
  assert.deepEqual(nested.prefixes, ["c/d/"]);

  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = (await blobs.list({ delimiter: "/", limit: 1, ...(cursor === undefined ? {} : { cursor }) })).getOrThrow();
    seen.push(...page.objects.map(o => o.key), ...(page.prefixes ?? []));
    cursor = page.cursor;
  } while (cursor !== undefined);
  assert.deepEqual(seen, ["a-1", "a/", "b", "c/"]);

  assert.equal((await blobs.list()).getOrThrow().prefixes, undefined);
});

test("blob putIfAbsent writes once, and stores omit optional methods the adapter lacks", async () => {
  const blobs = BlobStorage.make("Blobs", MemoryBlobAdapter());
  assert.equal((await blobs.putIfAbsent("k", new Uint8Array([1]))).getOrThrow(), true);
  assert.equal((await blobs.putIfAbsent("k", new Uint8Array([2]))).getOrThrow(), false);
  assert.deepEqual([...(await blobs.get("k")).getOrThrow().body], [1]);

  const { list: _list, putIfAbsent: _putIfAbsent, ...required } = MemoryBlobAdapter();
  const minimal = BlobStorage.make("Minimal", required);
  if (false) {
    // @ts-expect-error the adapter did not provide list
    minimal.list();
    // @ts-expect-error the adapter did not provide putIfAbsent
    minimal.putIfAbsent("k", new Uint8Array());
    // @ts-expect-error an in-process adapter cannot sign URLs
    blobs.uploadUrl("k", { expiresIn: 60 });
    // @ts-expect-error an in-process adapter cannot sign URLs
    blobs.downloadUrl("k", { expiresIn: 60 });
  }
});

test("RateLimiter over MemoryRateLimitAdapter denies over quota without consuming and resets", async () => {
  const clock = Clock.manual();
  const limiter = RateLimiter.make("Api", MemoryRateLimitAdapter({ limit: 3, windowSeconds: 1, clock }));
  assert.equal(limiter._tag, "Api");
  assert.equal(limiter.limit, 3);
  assert.equal(limiter.windowSeconds, 1);
  assert.equal((await limiter.allow("k", { cost: 2 })).getOrThrow(), true);
  assert.equal((await limiter.allow("k", { cost: 2 })).getOrThrow(), false);
  assert.equal((await limiter.allow("k")).getOrThrow(), true);
  assert.equal((await limiter.allow("k")).getOrThrow(), false);
  clock.advance(1000).getOrThrow();
  assert.equal((await limiter.allow("k", { cost: 3 })).getOrThrow(), true);
});

test("allow rejects a bad cost before calling the adapter and turns adapter rejections into failures", async () => {
  let calls = 0;
  const limiter = RateLimiter.make("Api", {
    limit: 1,
    windowSeconds: 1,
    allow: async () => {
      calls++;
      throw new Error("down");
    },
  });
  for (const cost of [0, -1, 1.5, Number.NaN]) {
    const result = await limiter.allow("k", { cost });
    assert.ok(!result.ok && result.error instanceof InvalidCostError, String(cost));
  }
  assert.equal(calls, 0);
  const failed = await limiter.allow("k");
  assert.ok(!failed.ok && failed.error.message === "down");
});
