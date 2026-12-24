/**
 * Read through a {@link KeyValueStore}: return the cached value, or run a loader and cache
 * its result. Store and loader failures come back as typed `Result` errors. Values pass through
 * a codec to strings, `jsonCodec` by default. A `NotPresentError` from the store is a cache miss.
 *
 * Concurrent misses for the same key each run `load` unless the calls share a
 * {@link SingleFlight}. Single-flight only coalesces within one process.
 *
 * @example
 * ```ts
 * import { cacheAside, defineKey, KeyValueStore, MemoryAdapter } from "@d4ario0/stdx/unstable";
 *
 * const store = KeyValueStore.make("Profiles", MemoryAdapter());
 * const profile = defineKey<[id: string], { name: string }>({ namespace: "user", name: "profile", ttlSeconds: 60 });
 * const result = await cacheAside(store, profile("42"), async () => ({ name: "Ada" }));
 * if (result.ok) console.log(result.value.name); // "Ada"
 * else console.error(result.error._tag);
 * ```
 * @module
 */
import { AsyncResult, Result } from "../../Result.ts";
import type { BoundKey } from "./Key.ts";
import { CacheLoadError, CacheStoreError, NotPresentError, type CacheDecodeError } from "./PersistenceError.ts";
import { jsonCodec, type CacheCodec } from "./CacheCodec.ts";
import type { KeyValueStore } from "./KeyValueStore.ts";

/**
 * Callbacks for metrics or logs. Exceptions thrown by observers propagate to the caller.
 * @category types
 */
export interface CacheObserver {
  onHit?(key: string): void;
  /** `reason` is `"decode"` when an entry existed but its codec rejected it. */
  onMiss?(key: string, reason: "absent" | "decode", error?: CacheDecodeError): void;
  onSet?(key: string, ttlSeconds: number | undefined): void;
  /** A failed write after a successful load. The loaded value is still returned. */
  onSetError?(error: CacheStoreError): void;
}

/**
 * Options for {@link cacheAside}.
 * @category configuration
 */
export interface CacheAsideOptions<T, Stored extends string = string> {
  /** Overrides the bound key's TTL. Omit both to store without expiry. */
  readonly ttlSeconds?: number;
  /** Defaults to {@link jsonCodec}. */
  readonly codec?: CacheCodec<T, Stored>;
  readonly observer?: CacheObserver;
  /** Share one instance across calls to coalesce concurrent misses per key. */
  readonly singleFlight?: SingleFlight;
}

/**
 * Coalesces concurrent calls by key: while a call for a key is pending, later calls
 * receive the same promise. The entry is removed when the promise settles.
 *
 * @category construction
 */
export class SingleFlight {
  readonly #pending = new Map<string, Promise<unknown>>();

  /** Run `fn` unless a call for `key` is already pending, and resolve its outcome. */
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const pending = this.#pending.get(key);
    if (pending) return pending as Promise<T>;
    const promise = fn().finally(() => this.#pending.delete(key));
    this.#pending.set(key, promise);
    return promise;
  }
}

/**
 * Return the cached value for `key`, or call `load`, store its result and return it.
 * A decode failure counts as a miss. A failed write is reported to `observer.onSetError`
 * and does not fail the call. `undefined` results are returned but never cached.
 *
 * @returns `CacheStoreError` when the read fails, or `CacheLoadError` when `load` throws.
 * @category inspection
 */
export function cacheAside<T, Stored extends string = string>(
  store: KeyValueStore,
  key: BoundKey<T> | string,
  load: () => Promise<T>,
  options: CacheAsideOptions<T, Stored> = {},
): AsyncResult<T, CacheStoreError | CacheLoadError> {
  const keyString = typeof key === "string" ? key : key.key;
  const ttlSeconds = options.ttlSeconds ?? (typeof key === "string" ? undefined : key.ttlSeconds);
  const codec = (options.codec ?? jsonCodec) as CacheCodec<T, Stored>;
  const { observer } = options;

  const run = async (): Promise<Result<T, CacheStoreError | CacheLoadError>> => {
    const read = await store.get(keyString);
    if (!read.ok && !(read.error instanceof NotPresentError)) {
      const cause = read.error;
      return Result.error(
        new CacheStoreError({ operation: "get", key: keyString, message: "Cache read failed", cause }),
      );
    }
    const stored = read.ok ? (read.value as Stored) : undefined;
    if (stored !== undefined) {
      const decoded = codec.decode(stored);
      if (decoded.ok) {
        observer?.onHit?.(keyString);
        return Result.ok(decoded.value) as Result<T, never>;
      }
      observer?.onMiss?.(keyString, "decode", decoded.error);
    } else {
      observer?.onMiss?.(keyString, "absent");
    }

    const loaded = await Result.try(
      () => load(),
      cause => new CacheLoadError({ key: keyString, message: "Cache loader failed", cause }),
    );
    if (!loaded.ok || loaded.value === undefined) return loaded as Result<T, CacheLoadError>;

    const written = (await store.set(keyString, codec.encode(loaded.value), ttlSeconds)).mapError(
      cause => new CacheStoreError({ operation: "set", key: keyString, message: "Cache write failed", cause }),
    );
    if (written.ok) observer?.onSet?.(keyString, ttlSeconds);
    else observer?.onSetError?.(written.error);
    return loaded as Result<T, never>;
  };

  const { singleFlight } = options;
  return new AsyncResult((resolve, reject) => {
    (singleFlight ? singleFlight.run(keyString, run) : run()).then(resolve, reject);
  });
}
