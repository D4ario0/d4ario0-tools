# @d4ario0/stdx

## 0.2.0

### Minor Changes

- a9efde9: Modules built around one class are now that class at the root: `Cache`, `Cron`, `Deferred`, `Queue`, `Semaphore`, `Graph`, `PriorityQueue`, `Trie`, `BigDecimal` and `Rational`. `Queue`, `Semaphore`, `Cron`, `Cache` and `Deferred` have methods, and `ManualClock` and `LocalAlarm` are classes too. No constructor throws: fallible construction stays in a static `make` that returns a `Result`.
  
  **Breaking:** the function forms, errors and types of these modules are no longer reachable from the root or from `/async` and `/math`. Call the method, or import the subpath:
  
  ```ts
  // before
  import { Cache } from "@d4ario0/stdx";
  Cache.get(cache, "a");
  // after
  cache.get("a");
  // or
  import * as Cache from "@d4ario0/stdx/cache";
  Cache.get(cache, "a");
  ```
  
  **Deprecated:** `Log` (use `Logging`), `fromIterable` in `Graph`, `Map`, `PriorityQueue`, `Set` and `Trie` (use `from`), `make` in the same five modules (use `of`), and in `Queue` `endUnsafe`, `failCause`, `failCauseUnsafe`, `shutdownUnsafe`, `flushUnsafe`, `sizeUnsafe` and `isFullUnsafe` (use the names without `Unsafe` or `Cause`).
  
  Only documented subpaths resolve now. Undocumented ones that a wildcard let through, such as `@d4ario0/stdx/Async/index`, do not.
- 5f75e43: Logging no longer throws. A sink or `context` callback that fails is reported once on `console.error`, and the other sinks still get the message. Batched and file sinks keep writing after a failed batch; `flush()` and `close()` still return the first failure.
- c53bf17: Add lowercase subpaths next to the existing ones (`@d4ario0/stdx/xml`, `/result`, `/node`, `/unstable/storage`), `ok`, `err`, `fn` and `gen` exports, and `Logging` as another name for `Log`. Editor auto-import suggests the lowercase paths.

### Patch Changes

- 73c9427: `Cache` no longer pulls the Temporal polyfill into a bundle.
- 08d2bbc: The package includes the license texts of the third-party code it contains.
