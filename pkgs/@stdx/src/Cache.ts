/**
 * Store values in a bounded least-recently-used cache. Entries can expire after a
 * configured TTL, and concurrent requests for the same key can share a loader.
 * A custom clock that throws causes a `Panic` when read.
 *
 * @example
 * ```ts
 * import { Cache } from "@d4ario0/stdx";
 *
 * const cache = Cache.make<string, number>({ capacity: 100, ttl: 60_000 }).getOrThrow();
 * Cache.set(cache, "answer", 42);
 * Cache.get(cache, "answer"); // 42
 * ```
 * @module
 */
import * as Clock from "./Async/Clock.ts";
import * as Num from "./Num.ts";
import { guard, guardAsync } from "./_internal/guard.ts";
import { AsyncResult, Result } from "./Result.ts";
import { TaggedError } from "./Data/TaggedErrors.ts";

/**
 * Cache configuration. TTL is measured in milliseconds from insertion.
 *
 * @category configuration
 */
export interface Options {
  readonly capacity: number;
  readonly ttl?: number;
  readonly clock?: Pick<Clock.Clock, "monotonic"> | (() => number);
}
/** An opaque cache. */
declare const brand: unique symbol;
/**
 * A bounded store with optional expiration and shared loads per key.
 *
 * @category types
 */
export interface Cache<K, V, E = never> {
  readonly capacity: number;
  readonly ttl?: number;
  readonly [brand]: (key: K, value: V, error: E) => [K, V, E];
}
type Entry<V> = { value: V; expires: number };
class State<K, V, E> implements Cache<K, V, E> {
  declare readonly [brand]: (key: K, value: V, error: E) => [K, V, E];
  readonly capacity: number;
  readonly ttl?: number;
  readonly clock: () => number;
  readonly entries = new Map<K, Entry<V>>();
  readonly pending = new Map<K, Promise<Result<V, E>>>();
  constructor(options: Options) {
    this.capacity = options.capacity;
    this.ttl = options.ttl;
    const clock = options.clock ?? Clock.system;
    this.clock = typeof clock === "function" ? clock : () => clock.monotonic();
  }
  lookup(key: K): Entry<V> | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.ttl !== undefined) {
      const now = this.now();
      if (!Num.isFinite(now)) return undefined;
      if (entry.expires <= now) {
        this.entries.delete(key);
        return undefined;
      }
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }
  purgeExpired(now: number) {
    if (!Num.isFinite(now)) return;
    for (const [key, entry] of this.entries) {
      if (entry.expires <= now) this.entries.delete(key);
    }
  }
  now() {
    return guard("Cache clock", this.clock);
  }
}
const state = <K, V, E>(cache: Cache<K, V, E>) => cache as State<K, V, E>;
/**
 * The capacity or time to live is invalid.
 *
 * @category errors
 */
export class InvalidConfig extends /* @__PURE__ */ TaggedError("Cache.InvalidConfig")<{
  field: "capacity" | "ttl";
  value: number;
}> {}

/**
 * Validate capacity and lifetime before allocating state.
 *
 * @returns `InvalidConfig` unless capacity is a non-negative safe integer and any TTL is finite and non-negative.
 *
 * @category construction
 */
export function make<K, V, E = never>(options: Options): Result<Cache<K, V, E>, InvalidConfig> {
  const { capacity, ttl } = options;
  if (!Num.isSafeInteger(capacity) || capacity < 0)
    return Result.error(new InvalidConfig({ field: "capacity", value: capacity }));
  if (ttl !== undefined && (!Num.isFinite(ttl) || ttl < 0))
    return Result.error(new InvalidConfig({ field: "ttl", value: ttl }));
  return Result.ok(new State<K, V, E>(options));
}
/**
 * Read a value and mark it as most recently used. Returns undefined on a miss.
 *
 * @category inspection
 */
export function get<K, V, E>(cache: Cache<K, V, E>, key: K): V | undefined {
  return state(cache).lookup(key)?.value;
}
/**
 * Store a value, replacing any pending load and evicting the least recently used entry if full.
 *
 * @category updates
 */
export function set<K, V, E>(cache: Cache<K, V, E>, key: K, value: V): void {
  const c = state(cache);
  const now = !c.capacity || c.ttl === undefined ? 0 : c.now();
  const expires = c.ttl === undefined ? Infinity : now + c.ttl;
  if (c.ttl !== undefined && !Num.isFinite(expires)) return;
  c.pending.delete(key);
  c.entries.delete(key);
  if (!c.capacity) return;
  if (c.ttl !== undefined && c.entries.size >= c.capacity) {
    c.purgeExpired(now);
  }
  c.entries.set(key, { value, expires });
  if (c.entries.size > c.capacity) c.entries.delete(c.entries.keys().next().value!);
}
/**
 * Remove a key and prevent any in-flight load from storing its result.
 *
 * @category updates
 */
export function invalidate<K, V, E>(cache: Cache<K, V, E>, key: K): boolean {
  const c = state(cache);
  const pending = c.pending.delete(key);
  return c.entries.delete(key) || pending;
}
/**
 * Remove all entries and prevent in-flight loads from repopulating the cache.
 *
 * @category updates
 */
export function clear<K, V, E>(cache: Cache<K, V, E>): void {
  const c = state(cache);
  c.entries.clear();
  c.pending.clear();
}
/**
 * Count live entries, removing expired entries first.
 *
 * @category inspection
 */
export function size<K, V, E>(cache: Cache<K, V, E>): number {
  const c = state(cache);
  if (c.ttl !== undefined) c.purgeExpired(c.now());
  return c.entries.size;
}
/**
 * Return a cached value or share a same-key load. Failed results are never cached.
 *
 * @returns The cached value or loader outcome. A thrown or rejected loader rejects all shared waits with `Panic`.
 *
 * @category loading
 */
export function getOrLoad<K, V, E>(
  cache: Cache<K, V, E>,
  key: K,
  load: (key: K) => Result<V, E> | Promise<Result<V, E>>,
): AsyncResult<V, E> {
  return new AsyncResult((resolve, reject) => {
    loadShared(cache, key, load).then(resolve, reject);
  });
}

async function loadShared<K, V, E>(
  cache: Cache<K, V, E>,
  key: K,
  load: (key: K) => Result<V, E> | Promise<Result<V, E>>,
): Promise<Result<V, E>> {
  const c = state(cache);
  const entry = c.lookup(key);
  if (entry) return Result.ok(entry.value) as Result<V, E>;
  const existing = c.pending.get(key);
  if (existing) return existing;
  const promise = Promise.resolve().then(() =>
    guardAsync("Cache.getOrLoad loader", () => load(key)),
  );
  c.pending.set(key, promise);
  try {
    const result = await promise;
    if (c.pending.get(key) === promise && result.ok) set(cache, key, result.value);
    return result;
  } finally {
    if (c.pending.get(key) === promise) c.pending.delete(key);
  }
}
