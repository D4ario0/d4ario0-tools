/**
 * Log messages with fields. Call `Logger.info` and the other level methods directly: they write
 * pretty text to the console at `info` and above. An application calls `configure` once to set
 * the level, the format and the keys to mask. Library code takes a named logger with `get`,
 * which follows the configuration and stays silent until the application configures logging.
 *
 * A string message can name fields in braces: `"Saved {rows} rows"`. Put an error in an `error`
 * field: formatters keep its name, message, payload, stack and cause chain. Log a failed `Result`
 * without unwrapping it with `result.tapError(log.failure("Lookup failed"))`.
 *
 * Logging never throws. If a sink or `context` throws, the failure is written to `console.error`,
 * once per source, and the message still goes to the other sinks.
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
import { interpolate } from "../_internal/log/interpolate.ts";
import { isEnabled as passes, type LogLevel, type Severity } from "../_internal/log/level.ts";
import { deliver, report } from "../_internal/log/report.ts";
import { rewrite } from "../_internal/log/rewrite.ts";
import { make as makeRecord, type Fields, type LogRecord } from "./LogRecord.ts";
import { console as consoleSink, type Sink } from "./Sink.ts";
import { json, logFmt } from "./Formatter.ts";

export type { LogLevel, Severity } from "../_internal/log/level.ts";
export type { Fields } from "./LogRecord.ts";

/** A logger. Take one from {@link get} or {@link make}, or use the module functions directly. */
export interface Logger {
  /** Write at the given severity. */
  log(level: Severity, message: unknown, fields?: Fields): void;
  trace(message: unknown, fields?: Fields): void;
  debug(message: unknown, fields?: Fields): void;
  info(message: unknown, fields?: Fields): void;
  warn(message: unknown, fields?: Fields): void;
  error(message: unknown, fields?: Fields): void;
  fatal(message: unknown, fields?: Fields): void;
  /** Whether a message at this severity would be written. Check it before computing an expensive message. */
  isEnabled(level: Severity): boolean;
  /** The same logger, with these fields added to every message. */
  with(fields: Fields): Logger;
  /** The same logger, one category deeper: `get("billing").child("invoices")` logs as `billing.invoices`. */
  child(name: string): Logger;
  /**
   * A callback for `tapError` that logs the failure under `error` at `level` (`"warn"` unless
   * given) and keeps the result unchanged: `loadUser(id).tapError(log.failure("Lookup failed"))`.
   */
  failure(message: string, level?: Severity): (error: unknown) => void;
}

/** How a logger writes. Every setting is optional. */
export interface Settings {
  /** Lowest severity written. Defaults to `"info"`. `"all"` writes everything and `"none"` nothing. */
  readonly level?: LogLevel;
  /** Console output format. Defaults to `"pretty"`. Ignored when `sink` is given. */
  readonly format?: "pretty" | "json" | "logfmt";
  /** Field names, or patterns, whose values are replaced by `[Redacted]` at any depth. Names ignore case. */
  readonly redact?: readonly (string | RegExp)[];
  /** Your own output instead of the console. A list writes to each in order. */
  readonly sink?: Sink | readonly Sink[];
  /** Fields added to every message. */
  readonly fields?: Fields;
  /**
   * Fields for the code that is running now, read on every message, such as a request id kept in
   * `AsyncLocalStorage`. `NodeLogContext.current` from `@d4ario0/stdx/node` provides one.
   * They override `fields` and are overridden by `with` and the message's own fields.
   */
  readonly context?: () => Fields | undefined;
}

interface Resolved {
  readonly level: LogLevel;
  readonly sinks: readonly Sink[];
  readonly redact?: (key: string) => boolean;
  readonly fields: Fields;
  readonly context?: () => Fields | undefined;
}

function resolve(settings: Settings): Resolved {
  const formats = { pretty: undefined, json, logfmt: logFmt };
  const sinks = settings.sink === undefined
    ? [consoleSink({ formatter: formats[settings.format ?? "pretty"] })]
    : Array.isArray(settings.sink) ? settings.sink.slice() : [settings.sink as Sink];
  const patterns = settings.redact ?? [];
  const names = new Set(patterns.filter(p => typeof p === "string").map(p => p.toLowerCase()));
  const regexps = patterns.filter(p => p instanceof RegExp);
  const redact = patterns.length
    ? (key: string) => names.has(key.toLowerCase()) || regexps.some(p => { p.lastIndex = 0; return p.test(key); })
    : undefined;
  return { level: settings.level ?? "info", sinks, redact, fields: { ...settings.fields }, context: settings.context };
}

function contextOf(c: Resolved): Fields | undefined {
  try {
    return c.context?.();
  } catch (cause) {
    report(c, "The context callback", cause);
    return undefined;
  }
}

// One implementation for every logger. `config` is read on every call, which is what lets a
// logger from `get` follow a later `configure`. `undefined` means silent.
function build(config: () => Resolved | undefined, category: readonly string[], bound: Fields): Logger {
  const isEnabled = (level: Severity) => {
    const c = config();
    return c !== undefined && c.sinks.length > 0 && passes(level, c.level);
  };
  function log(logLevel: Severity, message: unknown, fields?: Fields) {
    const c = config();
    if (!c || !c.sinks.length || !passes(logLevel, c.level)) return;
    let record: LogRecord;
    try {
      const merged = rewrite({ ...c.fields, ...contextOf(c), ...bound, ...fields }, { redactables: true, key: c.redact }) as Fields;
      const text = typeof message === "string" ? interpolate(message, merged) : rewrite(message, { redactables: true, key: c.redact });
      record = makeRecord({ category, logLevel, message: text, fields: merged });
    } catch (cause) {
      report(c, "Reading the message or its fields", cause);
      // The values could not be masked, so none of them are written.
      record = makeRecord({ category, logLevel, message: typeof message === "string" ? message : "[unprintable]" });
    }
    for (const sink of c.sinks) deliver(sink, record);
  }
  const at = (level: Severity) => (message: unknown, fields?: Fields) => log(level, message, fields);
  return {
    log, isEnabled,
    trace: at("trace"), debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error"), fatal: at("fatal"),
    failure: (message, level = "warn") => error => log(level, message, { error }),
    with: fields => build(config, category, { ...bound, ...fields }),
    child: name => build(config, [...category, name], bound),
  };
}

/**
 * An independent logger with its own settings. Later calls to {@link configure} do not change
 * it. Use it in tests, or to hand a library a logger of its own.
 *
 * @example
 * ```ts
 * const sink = Logging.Sink.memory();
 * const log = Logger.make({ level: "debug", sink });
 * log.debug("Cache miss for {key}", { key: "user:1" });
 * sink.records[0]?.message; // "Cache miss for user:1"
 * ```
 * @category construction
 */
export function make(settings: Settings = {}): Logger {
  const resolved = resolve(settings);
  return build(() => resolved, [], {});
}

let configured: Resolved | undefined;
let fallback: Resolved | undefined;
const current = () => configured ?? (fallback ??= resolve({}));
const root = build(current, [], {});

/**
 * Set how the program logs. Call it once, at the application's entry point. Library code must
 * not call it. Loggers from {@link get}, and the module functions, follow it from the next message.
 *
 * @example
 * ```ts
 * Logger.configure({ level: "debug", format: "json", redact: ["password", /token$/i] });
 * Logger.info("Signed in", { user: "ada", password: "hunter2" });
 * // {"timestamp":"2026-…","level":"INFO","message":"Signed in","user":"ada","password":"[Redacted]"}
 * ```
 * @category configuration
 */
export function configure(settings: Settings): void {
  configured = resolve(settings);
}

/**
 * Forget the configuration: module functions go back to pretty console output at `info`, and
 * loggers from {@link get} go silent.
 * @category configuration
 */
export function reset(): void {
  configured = undefined;
}

/**
 * A named logger for a library or a part of a program. Take it once at module level: it follows
 * {@link configure} from the next message, and writes nothing until the application has
 * configured logging, so a library never prints on its own.
 *
 * @param name - The category, such as `"billing"`. Use `child` for deeper levels.
 * @example
 * ```ts
 * const log = Logger.get("billing");
 * export function charge(cents: number) {
 *   log.info("Charging {cents}", { cents });
 * }
 * ```
 * @category construction
 */
export function get(name: string): Logger {
  return build(() => configured, [name], {});
}

/** Write at the given severity with the default logger. @category logging */
export const log: Logger["log"] = root.log;
/** Write a Trace message with the default logger. @category logging */
export const trace: Logger["trace"] = root.trace;
/** Write a Debug message with the default logger. @category logging */
export const debug: Logger["debug"] = root.debug;
/** Write an Info message with the default logger. @category logging */
export const info: Logger["info"] = root.info;
/** Write a Warn message with the default logger. @category logging */
export const warn: Logger["warn"] = root.warn;
/** Write an Error message with the default logger. @category logging */
export const error: Logger["error"] = root.error;
/** Write a Fatal message with the default logger. @category logging */
export const fatal: Logger["fatal"] = root.fatal;
/** Whether the default logger would write at this severity. @category logging */
export const isEnabled: Logger["isEnabled"] = root.isEnabled;
/**
 * A `tapError` callback that logs the failure with the default logger, at `"warn"` unless given.
 * @example
 * ```ts
 * import { Logger, Result } from "@d4ario0/stdx";
 *
 * Result.error("offline").tapError(Logger.failure("Sync failed"));
 * // 2026-… [WARN] Sync failed {"error":"offline"}
 * ```
 * @category logging
 */
export const failure: Logger["failure"] = root.failure;

/**
 * The default logger with these fields on every message.
 * @example
 * ```ts
 * Logger.with({ requestId: "r1" }).info("Invoice saved");
 * // 2026-… [INFO] Invoice saved {"requestId":"r1"}
 * ```
 * @category context
 */
const withFields = (fields: Fields): Logger => root.with(fields);
export { withFields as with };
