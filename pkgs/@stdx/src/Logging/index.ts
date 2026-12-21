/**
 * Logging. `Logger` is all most programs need: log with `Logger.info`, set the level and format
 * once with `Logger.configure`, and take a named logger with `Logger.get`. The other modules are
 * for writing your own output: `Sink` and `Formatter` turn a `LogRecord` into text somewhere.
 * `Redacted` hides one secret, and `Redactable` lets a type choose what it logs.
 *
 * @example
 * ```ts
 * import { Logger } from "@d4ario0/stdx";
 *
 * Logger.info("Saved {rows} rows", { rows: 4 });
 * // 2026-… [INFO] Saved 4 rows {"rows":4}
 * ```
 * @module
 */
export * as Logger from "./Logger.ts";
/** Write records to the console, to memory for tests, to a file, or to your own batched output. */
export * as Sink from "./Sink.ts";
/** Turn a record into pretty text, JSON, logfmt or a JSON-compatible object. */
export * as Formatter from "./Formatter.ts";
/** The record a logger hands to each sink: message, level, category, fields and time. */
export * as LogRecord from "./LogRecord.ts";
/** Wrap one secret so string, JSON and console output show REDACTED. */
export * as Redacted from "./Redacted.ts";
/** Let your own types choose what appears in logs, so a field added later does not leak by default. */
export * as Redactable from "./Redactable.ts";
