/**
 * Cache a declared slice of keys with per-group TTLs. {@link TypedCache} pairs a
 * {@link KeyValueStore} with a `TupleKeyring`, so each tuple's value type and TTL come
 * from one `KeySpec` union. Named to avoid clashing with core's in-process `Cache`.
 *
 * @example
 * ```ts
 * import { Temporal } from "@d4ario0/stdx";
 * import { KeyValueStore, MemoryAdapter, TupleKeyring, TypedCache, type KeySpec } from "@d4ario0/stdx/Unstable";
 *
 * type Specs = KeySpec<["user", "seen", userId: string], Temporal.Instant>;
 * const cache = new TypedCache<Specs>({
 *   store: KeyValueStore.make("Seen", MemoryAdapter()),
 *   keys: new TupleKeyring<Specs>({ "user:seen": 60 }),
 * });
 * const seen = await cache.get(["user", "seen", "42"], async () => Temporal.Now.instant());
 * if (seen.ok) console.log(seen.value.toString());
 * ```
 * @module
 */
import type { AsyncResult } from "../../Result.ts";
import type { AnyKeySpec, SpecValue, TupleKeyring } from "./Key.ts";
import { CacheStoreError, type CacheLoadError } from "./PersistenceError.ts";
import { cacheAside, type CacheObserver, type SingleFlight } from "./CacheAside.ts";
import type { CacheCodec } from "./CacheCodec.ts";
import type { KeyValueStore } from "./KeyValueStore.ts";

/**
 * Options for {@link TypedCache}.
 * @category configuration
 */
export interface TypedCacheOptions<Specs extends AnyKeySpec> {
  readonly store: KeyValueStore;
  readonly keys: TupleKeyring<Specs>;
  /** One codec for every value in the slice. Defaults to `jsonCodec`. */
  readonly codec?: CacheCodec<any, string>;
  readonly observer?: CacheObserver;
  readonly singleFlight?: SingleFlight;
}

/**
 * Typed cache-aside access to one slice of keys.
 * @category construction
 */
export class TypedCache<Specs extends AnyKeySpec> {
  readonly #options: TypedCacheOptions<Specs>;

  constructor(options: TypedCacheOptions<Specs>) {
    this.#options = options;
  }

  /** Read through the cache with the group TTL. See `cacheAside` for failure handling. */
  get<const Tuple extends Specs["tuple"]>(
    tuple: Tuple,
    load: () => Promise<SpecValue<Specs, Tuple>>,
  ): AsyncResult<SpecValue<Specs, Tuple>, CacheStoreError | CacheLoadError> {
    const { store, keys, ...options } = this.#options;
    return cacheAside(store, keys.key(tuple), load, options);
  }

  /** Remove the cached entry so the next `get` reloads it. */
  invalidate(tuple: Specs["tuple"]): AsyncResult<void, CacheStoreError> {
    const { key } = this.#options.keys.key(tuple);
    return this.#options.store
      .delete(key)
      .mapError(cause => new CacheStoreError({ operation: "delete", key, message: "Cache delete failed", cause }));
  }
}
