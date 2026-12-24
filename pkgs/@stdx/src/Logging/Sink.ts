/**
 * Send records somewhere. A `Sink` is a function that takes a record. This module builds the common ones:
 *
 * - `console`: format records and write them to the console.
 * - `memory`: collect records in an array, for tests (`sink.records`).
 * - `file`: append lines to a file through a `FileSystem` adapter.
 * - `batched`: buffer writes and deliver them in order, with `flush()` and `close()` that report the first
 *   failure. Use it when the destination is written asynchronously.
 *
 * `filter(sink, accept)` wraps a sink so it only sees accepted records, and `combine(...sinks)` delivers each
 * record to several sinks in order. A logger never rethrows what a sink throws: it writes the failure to
 * `console.error`, once per sink, and carries on with the other sinks.
 *
 * @example
 * ```ts
 * import { Logging } from "@d4ario0/stdx";
 *
 * const sink = Logging.Sink.memory();
 * sink(Logging.LogRecord.make({ message: "Ready", logLevel: "info" }));
 * sink.records[0]?.message; // "Ready"
 * ```
 *
 * @module
 */
import type { LogRecord } from "./LogRecord.ts";
import type { Formatter } from "./Formatter.ts";
import { batch, InvalidWindow, type BatchedSink } from "../_internal/log/batch.ts";
export { InvalidWindow, type BatchedSink };
import { deliver } from "../_internal/log/report.ts";
import { writeConsole } from "../_internal/log/console.ts";
import { pretty, browserArgs, json } from "./Formatter.ts";
import type { Result } from "../Result.ts";
import type { FileSystem, FileSystemError } from "../FileSystem.ts";

/**
 * A function that consumes one event.
 *
 * @category types
 */
export type Sink = (record: LogRecord) => void;

/**
 * Format accepted records and pass the output to a synchronous writer.
 *
 * @category construction
 */
export const write = <T>(format: Formatter<T>, output: (value: T) => void): Sink =>
  record => output(format(record));

/**
 * Apply a predicate before the destination does any work.
 *
 * @category composition
 */
export const filter = (sink: Sink, accept: (record: LogRecord) => boolean): Sink => record => {
  if (accept(record)) sink(record);
};

/**
 * Deliver to each destination in order. One that throws is reported on `console.error` and does not
 * stop the others.
 *
 * @category composition
 */
export const combine = (...sinks: Sink[]): Sink => record => {
  for (const sink of sinks) deliver(sink, record);
};

/**
 * Capture records by reference for tests. Clear the array to release retained messages.
 *
 * @category construction
 */
export function memory() {
  const records: LogRecord[] = [];
  const sink: Sink = record => { records.push(record); };
  return Object.assign(sink, { records });
}

/**
 * Console methods needed for severity routing.
 *
 * @category types
 */
export type OutputConsole = Pick<Console, "log"> & Partial<Pick<Console, "error" | "warn" | "info" | "debug" | "trace">>;

/**
 * Options for severity-based console routing.
 *
 * @category configuration
 */
export interface ConsoleOptions {
  readonly console?: OutputConsole;
  /** Defaults to pretty output with inspectable objects in browsers. */
  readonly formatter?: Formatter<unknown>;
}

/**
 * Route to the corresponding console method, falling back to log.
 *
 * @category construction
 */
export function console(options: ConsoleOptions = {}): Sink {
  const { formatter, console: target = globalThis.console } = options;
  if (!formatter && typeof window !== "undefined") {
    return record => writeConsole(target, record.logLevel, ...browserArgs(record));
  }
  const render = formatter ?? pretty();
  return record => writeConsole(target, record.logLevel, render(record));
}

/**
 * Settings for ordered delivery. Return an Err from flush for recoverable write failures.
 *
 * @category configuration
 */
export interface BatchOptions<O, E = never> {
  /** Milliseconds from the first pending entry to the next flush. Defaults to 1000. */
  readonly window?: number;
  /** May deliver synchronously or asynchronously. Thrown defects become Panics. */
  readonly flush: (messages: O[]) => void | Result<void, E> | Promise<void | Result<void, E>>;
}

/**
 * Queue formatted output for serialized delivery. Await `close()` to drain pending records.
 * A failed batch is not retried, and later batches are still delivered.
 *
 * @returns A sink whose `flush()` and `close()` retain the first delivery failure, or
 * `InvalidWindow` unless `window` is an integer from 0 to 2,147,483,647 ms. A thrown or rejected
 * flush callback rejects `flush()` and `close()` with `Panic`.
 * The sink itself never throws: a record written after closing, or one that cannot be formatted, is
 * dropped and reported once on `console.error`.
 *
 * @category construction
 */
export function batched<T, E = never>(
  format: Formatter<T>, options: BatchOptions<T, E>,
): Result<BatchedSink<LogRecord, E>, InvalidWindow> {
  return batch(format, options);
}

/**
 * Options for {@link file}.
 *
 * @category configuration
 */
export interface FileOptions {
  /** One line per record. Defaults to JSON Lines. */
  readonly formatter?: Formatter<string>;
  /** Milliseconds from the first pending record to the next append. Defaults to 1000. */
  readonly window?: number;
  /** Permissions for a newly created file, where the adapter supports them. Defaults to `0o600`. */
  readonly mode?: number;
}

/**
 * Append formatted lines to a file in batches, through any `FileSystem` adapter.
 * The parent directory must exist. Await `close()` before exit to drain pending records.
 *
 * @example
 * ```ts
 * import { FileSystem, Logging, Logger } from "@d4ario0/stdx";
 *
 * const fs = FileSystem.memory();
 * const sink = Logging.Sink.file(fs, "/app.jsonl").getOrThrow();
 * Logger.make({ sink }).info("ready");
 * const closed = await sink.close(); // Err(FileSystemError) if an append failed
 * // /app.jsonl now holds one line:
 * // {"timestamp":"2026-…","level":"INFO","message":"ready"}
 * ```
 * @returns A batched sink whose `flush()` and `close()` resolve to the first append failure,
 * or `InvalidWindow` unless `window` is an integer from 0 to 2,147,483,647 ms.
 *
 * @category construction
 */
export function file(
  fs: FileSystem, path: string, options: FileOptions = {},
): Result<BatchedSink<LogRecord, FileSystemError>, InvalidWindow> {
  const mode = options.mode ?? 0o600;
  return batch(options.formatter ?? json, {
    window: options.window,
    flush: lines => fs.appendFile(path, lines.join("\n") + "\n", { mode }),
  });
}
