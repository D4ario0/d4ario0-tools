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
 * cache.set("answer", 42);
 * cache.get("answer"); // 42
 * ```
 * @module
 */
import type * as Clock from "./Async/Clock.ts";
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
/**
 * The capacity or time to live is invalid.
 *
 * @category errors
 */
export class InvalidConfig extends /* @__PURE__ */ TaggedError("Cache.InvalidConfig")<{
  field: "capacity" | "ttl";
  value: number;
}> {}

declare const brand: unique symbol;
type Entry<V> = { value: V; expires: number };
type Load<K, V, E> = (key: K) => Result<V, E> | Promise<Result<V, E>>;

/**
 * A bounded store with optional expiration and shared loads per key. Create one with `Cache.make`,
 * which returns invalid options as an error. The methods and the module functions do the same.
 *
 * @example
 * ```ts
 * import { Cache } from "@d4ario0/stdx/cache";
 *
 * const cache = Cache.make<string, number>({ capacity: 100, ttl: 60_000 });
 * if (cache.ok) {
 *   cache.value.set("answer", 42);
 *   cache.value.get("answer"); // 42
 * }
 * ```
 *
 * @category types
 */
export class Cache<K, V, E = never> {
  declare readonly [brand]: (key: K, value: V, error: E) => [K, V, E];
  readonly capacity: number;
  readonly ttl?: number;
  readonly #clock: () => number;
  readonly #entries = new Map<K, Entry<V>>();
  readonly #pending = new Map<K, Promise<Result<V, E>>>();

  private constructor(options: Options) {
    this.capacity = options.capacity;
    this.ttl = options.ttl;
    // Not `Clock.system`: that would put the Temporal polyfill in every bundle with a cache.
    const clock = options.clock ?? (() => performance.now());
    this.#clock = typeof clock === "function" ? clock : () => clock.monotonic();
  }

  /**
   * Validate capacity and lifetime before allocating state.
   *
   * @returns `InvalidConfig` unless capacity is a non-negative safe integer and any TTL is finite and non-negative.
   */
  static make<K, V, E = never>(options: Options): Result<Cache<K, V, E>, InvalidConfig> {
    const { capacity, ttl } = options;
    if (!Num.isSafeInteger(capacity) || capacity < 0)
      return Result.error(new InvalidConfig({ field: "capacity", value: capacity }));
    if (ttl !== undefined && (!Num.isFinite(ttl) || ttl < 0))
      return Result.error(new InvalidConfig({ field: "ttl", value: ttl }));
    return Result.ok(new Cache<K, V, E>(options));
  }

  /** Count live entries, removing expired entries first. */
  get size(): number {
    if (this.ttl !== undefined) this.#purgeExpired(this.#now());
    return this.#entries.size;
  }

  /** Read a value and mark it as most recently used. Returns undefined on a miss. */
  get(key: K): V | undefined {
    return this.#lookup(key)?.value;
  }

  /** Store a value, replacing any pending load and evicting the least recently used entry if full. */
  set(key: K, value: V): void {
    const { capacity, ttl } = this;
    const now = !capacity || ttl === undefined ? 0 : this.#now();
    const expires = ttl === undefined ? Infinity : now + ttl;
    if (ttl !== undefined && !Num.isFinite(expires)) return;
    this.#pending.delete(key);
    this.#entries.delete(key);
    if (!capacity) return;
    if (ttl !== undefined && this.#entries.size >= capacity) this.#purgeExpired(now);
    this.#entries.set(key, { value, expires });
    if (this.#entries.size > capacity) this.#entries.delete(this.#entries.keys().next().value!);
  }

  /** Remove a key and prevent any in-flight load from storing its result. */
  invalidate(key: K): boolean {
    const pending = this.#pending.delete(key);
    return this.#entries.delete(key) || pending;
  }

  /** Remove all entries and prevent in-flight loads from repopulating the cache. */
  clear(): void {
    this.#entries.clear();
    this.#pending.clear();
  }

  /**
   * Return a cached value or share a same-key load. Failed results are never cached.
   *
   * @returns The cached value or loader outcome. A thrown or rejected loader rejects all shared waits with `Panic`.
   */
  getOrLoad(key: K, load: Load<K, V, E>): AsyncResult<V, E> {
    return new AsyncResult((resolve, reject) => {
      this.#loadShared(key, load).then(resolve, reject);
    });
  }

  async #loadShared(key: K, load: Load<K, V, E>): Promise<Result<V, E>> {
    const entry = this.#lookup(key);
    if (entry) return Result.ok(entry.value) as Result<V, E>;
    const existing = this.#pending.get(key);
    if (existing) return existing;
    const promise = Promise.resolve().then(() =>
      guardAsync("Cache.getOrLoad loader", () => load(key)),
    );
    this.#pending.set(key, promise);
    try {
      const result = await promise;
      if (this.#pending.get(key) === promise && result.ok) this.set(key, result.value);
      return result;
    } finally {
      if (this.#pending.get(key) === promise) this.#pending.delete(key);
    }
  }

  #lookup(key: K): Entry<V> | undefined {
    const entry = this.#entries.get(key);
    if (!entry) return undefined;
    if (this.ttl !== undefined) {
      const now = this.#now();
      if (!Num.isFinite(now)) return undefined;
      if (entry.expires <= now) {
        this.#entries.delete(key);
        return undefined;
      }
    }
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    return entry;
  }

  #purgeExpired(now: number): void {
    if (!Num.isFinite(now)) return;
    for (const [key, entry] of this.#entries) {
      if (entry.expires <= now) this.#entries.delete(key);
    }
  }

  #now(): number {
    return guard("Cache clock", this.#clock);
  }
}

/**
 * Validate capacity and lifetime before allocating state.
 *
 * @returns `InvalidConfig` unless capacity is a non-negative safe integer and any TTL is finite and non-negative.
 *
 * @category construction
 */
export function make<K, V, E = never>(options: Options): Result<Cache<K, V, E>, InvalidConfig> {
  return Cache.make(options);
}
/**
 * Read a value and mark it as most recently used. Returns undefined on a miss.
 *
 * @category inspection
 */
export function get<K, V, E>(cache: Cache<K, V, E>, key: K): V | undefined {
  return cache.get(key);
}
/**
 * Store a value, replacing any pending load and evicting the least recently used entry if full.
 *
 * @category updates
 */
export function set<K, V, E>(cache: Cache<K, V, E>, key: K, value: V): void {
  cache.set(key, value);
}
/**
 * Remove a key and prevent any in-flight load from storing its result.
 *
 * @category updates
 */
export function invalidate<K, V, E>(cache: Cache<K, V, E>, key: K): boolean {
  return cache.invalidate(key);
}
/**
 * Remove all entries and prevent in-flight loads from repopulating the cache.
 *
 * @category updates
 */
export function clear<K, V, E>(cache: Cache<K, V, E>): void {
  cache.clear();
}
/**
 * Count live entries, removing expired entries first.
 *
 * @category inspection
 */
export function size<K, V, E>(cache: Cache<K, V, E>): number {
  return cache.size;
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
  return cache.getOrLoad(key, load);
}
