/**
 * The d4ario0 standard library. Every module is available here and from its subpath.
 * Folder subpaths (`@d4ario0/stdx/async`, `/data`, `/encoding`, `/crypto`, `/http`, `/logging`, `/math`, `/net`, `/stream`) group
 * related modules.
 *
 * Most modules are namespaces here (`Json.parse`). A module built around one class is that class
 * (`Cache.make`, `new Deferred()`); its errors, types and function forms come from its subpath.
 *
 * @packageDocumentation
 */
export * from "./Result.ts";
export * from "./Data/TaggedErrors.ts";
export * as Data from "./Data/index.ts";
export { Redacted, Redactable } from "./Logging/index.ts";

export * from "./Async/index.ts";
export * from "./Encoding/index.ts";
/** Web Crypto: hash, authenticate, encrypt, sign, derive and wrap keys. Namespaced to avoid clashing with `Hash`. */
export * as Crypto from "./Crypto/index.ts";
export * from "./Http/index.ts";
export * from "./Net/index.ts";
export * from "./Stream/index.ts";
/**
 * Same as `Logging`.
 * @deprecated Use `Logging`.
 */
export * as Log from "./Logging/index.ts";
/** Create structured log records, filter by severity or category and route formatted output to sinks. */
export * as Logging from "./Logging/index.ts";
/** Log messages, configure the default logger or create independent loggers. */
export * as Logger from "./Logging/Logger.ts";

/** Filter, group, sort and batch arrays without mutating them, directly or through a chain. */
export * as Arr from "./Arr.ts";
/** Absolute value, gcd, lcm, powers of ten and division with explicit rounding for `bigint`. */
export * as BigInt from "./BigInt.ts";
/** Exact arithmetic: `BigDecimal`, `Rational`, `IntegerMath`, `Stats` and their shared `MathError`. */
export * from "./Math/index.ts";
/** Generate, combine, slice, compare and search byte arrays, and read `Blob`s into bytes. */
export * as Bytes from "./Bytes.ts";
/** Store expiring entries, evict least recently used keys and share concurrent loads. */
export { Cache } from "./Cache.ts";
/** Non-cryptographic checksums such as CRC-32. */
export * as Checksum from "./Checksum.ts";
/** Compress and decompress gzip, zlib and raw DEFLATE with the platform streams. */
export * as Compression from "./Compression.ts";
/** Write console output, count events and scope groups and timers. */
export * as Console from "./Console.ts";
/** Compare arrays, records and data classes by value or implement custom equality. */
export * as Equals from "./Equals.ts";
/** Immutable directed or undirected graphs with traversal and shortest paths. */
export { Graph } from "./Graph.ts";
/** The file system port, helpers over any adapter and an in-memory adapter. Runtime adapters live in `@d4ario0/stdx/node` and `/browser`. */
export * as FileSystem from "./FileSystem.ts";
/** Hash values within a process or define custom hashes for domain objects. */
export * as Hash from "./Hash.ts";
/** Look up, update, transform and combine maps without mutating the input. */
export * as Map from "./Map.ts";
/** Parse and format numbers, check arithmetic, round values and compute statistics. */
export * as Num from "./Num.ts";
/** Inspect, select and update own properties without mutating the source record. */
export * as Obj from "./Obj.ts";
/** Immutable binary-heap priority queues with a custom comparator. */
export { PriorityQueue } from "./PriorityQueue.ts";
/** Sample numbers, choose items and shuffle collections with default or seeded generators. */
export * as Random from "./Random.ts";
/** Read, update and subscribe to mutable cells and derive read-only views. */
export * as Ref from "./Ref.ts";
/** Validate unknown input with synchronous or asynchronous Standard Schema v1 validators. */
export * as Schema from "./Schema.ts";
export { Service } from "./Service.ts";
/** Query, combine and transform sets without mutating the input. */
export * as Set from "./Set.ts";
/** Search, split and transform strings, change casing and iterate over lines. */
export * as Str from "./Str.ts";
/** Immutable prefix trees keyed by string. */
export { Trie } from "./Trie.ts";
/** Parse dates, times, instants and durations into Temporal values with typed errors. */
export * as DateTime from "./DateTime.ts";
/** Parse URLs, edit query parameters, join paths and convert `file:` URLs to and from native paths. */
export * as Url from "./Url.ts";
/** Apply synchronous steps to a value or compose them into a reusable function. */
export { flow, pipe } from "./Function.ts";
/** Construct and manipulate dates, times, durations and instants with the standard Temporal API. */
export { Temporal } from "./Temporal.ts";
/** Run an initializer on first call and return the same value afterwards. */
export * as Thunk from "./Thunk.ts";
