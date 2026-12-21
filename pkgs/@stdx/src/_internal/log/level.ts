/**
 * Severity ordering for the logger. `all` and `none` are thresholds only: `all` lets every
 * message through and `none` silences a logger.
 *
 * @internal
 * @module
 */

/** A threshold for `Logger.configure` and `Logger.make`. */
export type LogLevel = "all" | "trace" | "debug" | "info" | "warn" | "error" | "fatal" | "none";
/** The severity of one message. */
export type Severity = Exclude<LogLevel, "all" | "none">;

const ordinals: Record<LogLevel, number> = {
  all: Number.MIN_SAFE_INTEGER, trace: 0, debug: 10000, info: 20000,
  warn: 30000, error: 40000, fatal: 50000, none: Number.MAX_SAFE_INTEGER,
};

/** Whether a message at `level` passes `minimum`. */
export const isEnabled = (level: Severity, minimum: LogLevel): boolean => ordinals[level] >= ordinals[minimum];
