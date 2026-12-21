/**
 * The errors of the storage and caching modules, each a tagged class with a `Persistence.` tag:
 *
 * - `CacheStoreError`: a store adapter threw or rejected; `cause` holds the original exception.
 * - `CacheLoadError`: the `load` callback of `cacheAside` threw or rejected; nothing was cached.
 * - `CacheDecodeError`: a stored entry could not be decoded (wrong envelope version, legacy format or invalid JSON).
 * - `DuplicateKeyError`: a key template was registered twice in one `KeyRegistry`.
 * - `NotPresentError`: `KeyValueStore.get` or `take` found no value for the key.
 * - `InvalidTtlError`: a `ttl` or `expiresIn` that is not a whole number of seconds.
 * - `InvalidCostError`: a `RateLimiter` `cost` that is not a positive integer.
 *
 * `isPersistenceError` tells them from errors your own callbacks produce.
 *
 * @example
 * ```ts
 * import { cacheAside, KeyValueStore, MemoryAdapter, isPersistenceError } from "@d4ario0/stdx/Unstable";
 *
 * const store = KeyValueStore.make("Greetings", MemoryAdapter());
 * const result = await cacheAside(store, "greeting", async () => "hi");
 * if (!result.ok && isPersistenceError(result.error)) console.log(result.error._tag);
 * ```
 *
 * @module
 */
import { TaggedError } from "../../Data/TaggedErrors.ts";

/**
 * A store adapter threw or rejected. `cause` holds the original exception.
 *
 * @category errors
 */
export class CacheStoreError extends /* @__PURE__ */ TaggedError("Persistence.CacheStoreError")<{
  operation: "get" | "set" | "delete";
  key: string;
  message: string;
  cause: unknown;
}> {}

/**
 * The `load` callback passed to `cacheAside` threw or rejected. Nothing was cached.
 *
 * @category errors
 */
export class CacheLoadError extends /* @__PURE__ */ TaggedError("Persistence.CacheLoadError")<{
  key: string;
  message: string;
  cause: unknown;
}> {}

/**
 * A stored entry could not be decoded: wrong envelope version, legacy format or invalid JSON.
 * `cacheAside` treats this as a miss rather than a failure.
 *
 * @category errors
 */
export class CacheDecodeError extends /* @__PURE__ */ TaggedError("Persistence.CacheDecodeError")<{
  message: string;
  cause?: unknown;
}> {}

/**
 * A key template (`namespace:name`) was registered twice in the same `KeyRegistry`.
 *
 * @category errors
 */
export class DuplicateKeyError extends /* @__PURE__ */ TaggedError("Persistence.DuplicateKeyError")<{
  template: string;
  message: string;
}> {}

/**
 * `KeyValueStore.get` or `take` found no value for the key.
 *
 * @category errors
 */
export class NotPresentError extends /* @__PURE__ */ TaggedError("Persistence.NotPresentError")<{
  message: string;
  cause?: unknown;
}> {}

/**
 * A `ttl` or `expiresIn` is not a whole number of seconds: `KeyValueStore.set` and `setIfAbsent` need an
 * integer, and `BlobStorage.uploadUrl` and `downloadUrl` need a positive integer.
 *
 * @category errors
 */
export class InvalidTtlError extends /* @__PURE__ */ TaggedError("Persistence.InvalidTtlError")<{
  message: string;
  cause?: unknown;
}> {}

/**
 * The `cost` passed to `RateLimiter.allow` is not a positive integer.
 *
 * @category errors
 */
export class InvalidCostError extends /* @__PURE__ */ TaggedError("Persistence.InvalidCostError")<{
  message: string;
  cause?: unknown;
}> {}

const constructors = [
  CacheStoreError,
  CacheLoadError,
  CacheDecodeError,
  DuplicateKeyError,
  NotPresentError,
  InvalidTtlError,
  InvalidCostError,
] as const;

/**
 * Errors defined by this package.
 * @category types
 */
export type PersistenceError = InstanceType<(typeof constructors)[number]>;

/**
 * Narrow an unknown value to a package error without inspecting its message.
 * @category inspection
 */
export const isPersistenceError = (value: unknown): value is PersistenceError =>
  constructors.some(ErrorClass => value instanceof ErrorClass);
