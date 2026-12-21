/**
 * Key-value and blob storage ports with in-memory adapters, typed keys and cache-aside reads.
 * Adapters for real backends implement the `*Args` interfaces.
 * @module
 */
export * from "./PersistenceError.ts";
export * from "./KeyValueStore.ts";
export * from "./MemoryAdapter.ts";
export * from "./CacheCodec.ts";
export * from "./CacheAside.ts";
export * from "./TypedCache.ts";
export * from "./Key.ts";
export * from "./BlobStorage.ts";
export * from "./MemoryBlobAdapter.ts";
