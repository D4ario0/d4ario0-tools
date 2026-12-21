/**
 * The standard `Temporal` API for dates, times, durations and instants, ready to use on every runtime. It is
 * the runtime's own `globalThis.Temporal` when one exists and a bundled polyfill otherwise, chosen at run
 * time, and `@d4ario0/stdx` never touches the global. The polyfill ships in every bundle, about 250 KB unminified, even on
 * targets that never use it.
 *
 * Types always come from the Temporal specification, so code compiles the same either way. For parsing text
 * into Temporal values with typed errors, use `DateTime`.
 *
 * @example
 * ```ts
 * import { Temporal } from "@d4ario0/stdx";
 *
 * Temporal.PlainDate.from("2024-02-28").add({ days: 1 }).toString(); // "2024-02-29"
 * ```
 *
 * @module
 */
export { Temporal } from "./_internal/shims/temporal-polyfill/temporal-polyfill/full/index.js";
