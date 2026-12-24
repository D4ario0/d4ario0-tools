/**
 * Failure boundary for the logger. Logging must not break the program that logs, so a sink, a
 * `context` callback or a field that throws is reported on the console instead of being rethrown.
 *
 * @internal
 * @module
 */
import type { LogRecord } from "../../Logging/LogRecord.ts";

const reported = new WeakSet<object>();

/**
 * Write a failure to `console.error`, once per `source`, so a sink that is down does not flood the
 * console. Prints the stack only: other fields of the error have not been through redaction.
 */
export function report(source: object, what: string, cause: unknown): void {
  // Marked before writing: a console patched to call the logger cannot recurse.
  if (reported.has(source)) return;
  reported.add(source);
  try {
    const detail = cause instanceof Error ? cause.stack ?? cause.message : String(cause);
    globalThis.console.error(`[logger] ${what} failed. Later failures of the same source are not reported.\n${detail}`);
  } catch {
    // Nowhere left to report to.
  }
}

/** Hand a record to a sink. A throw, or the rejection of an async sink, is reported. */
export function deliver(sink: (record: LogRecord) => unknown, record: LogRecord): void {
  try {
    const result = sink(record);
    if (result instanceof Promise) result.catch(cause => report(sink, "A sink", cause));
  } catch (cause) {
    report(sink, "A sink", cause);
  }
}
