/**
 * The unit that moves through the logging pipeline. A record holds a message, a severity (`logLevel`), a
 * category path, a context object and a timestamp. Loggers create them and filters, formatters and sinks read
 * them. `LogRecord.make` builds one directly, which is mostly useful in tests of a custom sink or formatter.
 *
 * @example
 * ```ts
 * import { Logging } from "@d4ario0/stdx";
 *
 * const record = Logging.LogRecord.make({ message: "Ready", logLevel: "info" });
 * record.category; // []
 * ```
 *
 * @module
 */
import type { Severity } from "../_internal/log/level.ts";

/**
 * Context values keyed by field name.
 *
 * @category types
 */
export type Fields = Readonly<Record<string, unknown>>;

/**
 * One entry.
 *
 * @category configuration
 */
export interface Options<Message = unknown> {
  /** Payload passed to formatters without string coercion. */
  readonly message: Message;
  readonly logLevel: Severity;
  /** Event time. Defaults to the current time when formatting. */
  readonly date?: Date;
  /** Optional error or other diagnostic value. */
  readonly cause?: unknown;
  /** Context fields, such as service and request identifiers. */
  readonly fields?: Fields;
  /** Hierarchical source path, from the application to the component. */
  readonly category?: readonly string[];
}

/**
 * A complete event with a timestamp, category path and context.
 *
 * @category types
 */
export interface LogRecord<Message = unknown> extends Options<Message> {
  readonly date: Date;
  readonly category: readonly string[];
  readonly fields: Fields;
}

/**
 * Capture the time and copy the category and context. Payloads remain by reference.
 *
 * @category construction
 */
export function make<M>(entry: Options<M>): LogRecord<M> {
  return Object.freeze({
    ...entry,
    date: entry.date ?? new Date(),
    category: Object.freeze([...(entry.category ?? [])]),
    fields: Object.freeze({ ...entry.fields }),
  });
}
