/**
 * Write console output, count events and scope groups and timers. Use {@link make} to
 * direct output to a different console without changing global state. A scoped callback
 * that throws or rejects fails with `Panic`; its group or timer still closes.
 *
 * @example
 * ```ts
 * import { Console } from "@d4ario0/stdx";
 * Console.withGroup(() => Console.info("ready"), { label: "Startup" });
 * const total = Console.withTime(() => 2 + 3, "sum"); // 5
 * ```
 * @module
 */
import { guard, guardAsync } from "./_internal/guard.ts";

/** Console methods used by this module. */
type Methods = Pick<typeof globalThis.console,
  "assert" | "clear" | "count" | "countReset" | "debug" | "dir" | "dirxml" | "error" |
  "group" | "groupCollapsed" | "groupEnd" | "info" | "log" | "table" | "time" |
  "timeEnd" | "timeLog" | "trace" | "warn">;

/**
 * Custom targets need only log. Other output methods fall back to it.
 *
 * @category types
 */
export type Console = Pick<Methods, "log"> & Partial<Methods>;

/**
 * Optional label and initial collapsed state for a group.
 *
 * @category configuration
 */
export interface GroupOptions {
  readonly label?: string;
  readonly collapsed?: boolean;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return value !== null && (typeof value === "object" || typeof value === "function") &&
    "then" in value && typeof value.then === "function";
}

function scoped<T>(name: string, work: () => T, end: () => void): T {
  let pending = false;
  try {
    const value = guard(name, work);
    if (isThenable(value)) {
      // Native promise chaining preserves AsyncResult and its combinators.
      const promise = value instanceof Promise
        ? value.catch(cause => guard(name, () => { throw cause; })).finally(end)
        : guardAsync(name, () => Promise.resolve(value)).finally(end);
      pending = true;
      return promise as T;
    }
    return value;
  } finally {
    if (!pending) end();
  }
}

/**
 * Bind a console instance. Methods preserve the target as their receiver.
 * @param target - Console to use for output and cleanup.
 * @returns An independent set of console helpers.
 * @example
 * ```ts
 * const output = Console.make(globalThis.console);
 * output.info("ready");
 * ```
 * @category construction
 */
export function make<C extends Console>(target: C) {
  function output(method: "log" | "debug" | "error" | "info" | "trace" | "warn") {
    return (...args: unknown[]) => (target[method] ?? target.log).call(target, ...args);
  }

  return {
    consoleWith: <T>(fn: (target: C) => T): T => scoped("Console.consoleWith", () => fn(target), () => {}),
    assert(condition: boolean, ...args: unknown[]) {
      if (target.assert) target.assert(condition, ...args);
      else if (!condition) (target.error ?? target.log).call(target, "Assertion failed", ...args);
    },
    clear: () => target.clear?.(),
    count: (label?: string) => target.count?.(label),
    countReset: (label?: string) => target.countReset?.(label),
    debug: output("debug"),
    dir(item: unknown, options?: Parameters<Methods["dir"]>[1]) {
      if (target.dir) target.dir(item, options);
      else target.log(item);
    },
    dirxml: (...args: unknown[]) => (target.dirxml ?? target.log).call(target, ...args),
    error: output("error"),
    group: (...args: unknown[]) => target.group?.(...args),
    groupCollapsed: (...args: unknown[]) => (target.groupCollapsed ?? target.group)?.call(target, ...args),
    groupEnd: () => target.groupEnd?.(),
    info: output("info"),
    log: output("log"),
    table(data: unknown, properties?: readonly string[]) {
      if (target.table) target.table(data, properties?.slice());
      else target.log(data);
    },
    time: (label?: string) => target.time?.(label),
    timeEnd: (label?: string) => target.timeEnd?.(label),
    timeLog: (label?: string, ...args: unknown[]) => target.timeLog?.(label, ...args),
    trace: output("trace"),
    warn: output("warn"),
    withGroup<T>(work: () => T, options: GroupOptions = {}): T {
      const start = options.collapsed ? target.groupCollapsed ?? target.group : target.group;
      const end = target.groupEnd;
      if (!start || !end) return scoped("Console.withGroup", work, () => {});
      if (options.label === undefined) start.call(target);
      else start.call(target, options.label);
      return scoped("Console.withGroup", work, () => end.call(target));
    },
    withTime<T>(work: () => T, label?: string): T {
      const end = target.timeEnd;
      if (!target.time || !end) return scoped("Console.withTime", work, () => {});
      target.time(label);
      return scoped("Console.withTime", work, () => end.call(target, label));
    },
  };
}

const defaults = /* @__PURE__ */ (() => make(globalThis.console))();

/**
 * Pass the current global console to a callback and return whatever the callback returns.
 *
 * @param fn - Receives the global `console`.
 * @returns The callback's result. Callback failures become Panics.
 * @example
 * ```ts
 * Console.consoleWith(c => c.info("ready"));
 * ```
 * @category output
 */
export const consoleWith = /* @__PURE__ */ (() => defaults.consoleWith)();

/**
 * Print `"Assertion failed"` (plus any extra arguments) to stderr when the condition is false.
 * Does nothing when the condition is true, and does not throw.
 *
 * @param condition - The condition that must be true.
 * @param args - Optional message parts printed on failure.
 * @example
 * ```ts
 * const check = (items: readonly unknown[]) => Console.assert(items.length > 0, "expected at least one item");
 * ```
 * @category output
 */
export const assert = /* @__PURE__ */ (() => defaults.assert)();

/**
 * Clear the console when the runtime supports it. In environments without a terminal, this is a no-op.
 *
 * @example
 * ```ts
 * Console.clear();
 * ```
 * @category output
 */
export const clear = /* @__PURE__ */ (() => defaults.clear)();

/**
 * Increment a named counter and print its value, as `"<label>: <n>"`. The label defaults to `"default"`.
 *
 * @param label - Counter name.
 * @example
 * ```ts
 * Console.count("request"); // "request: 1"
 * Console.count("request"); // "request: 2"
 * ```
 * @category counters
 */
export const count = /* @__PURE__ */ (() => defaults.count)();

/**
 * Reset a named counter to zero. Later {@link count} calls start again at 1.
 *
 * @param label - Counter name. Defaults to `"default"`.
 * @example
 * ```ts
 * Console.countReset("request");
 * ```
 * @category counters
 */
export const countReset = /* @__PURE__ */ (() => defaults.countReset)();

/**
 * Write a debug-level message. Runtimes may hide it unless debug output is enabled.
 *
 * @param args - Values to print, formatted like `console.log`.
 * @example
 * ```ts
 * Console.debug("cache miss", { key: "user:1" });
 * ```
 * @category output
 */
export const debug = /* @__PURE__ */ (() => defaults.debug)();

/**
 * Print an object with inspection settings, like `util.inspect`.
 *
 * @param item - The value to inspect.
 * @param options - Display options, such as `{ depth: 4 }`.
 * @example
 * ```ts
 * Console.dir({ a: { b: { c: { d: 1 } } } }, { depth: null }); // prints every level
 * ```
 * @category output
 */
export const dir = /* @__PURE__ */ (() => defaults.dir)();

/**
 * Print an XML or DOM tree where the runtime supports it. Otherwise falls back to ordinary output.
 *
 * @param args - Values to print.
 * @example
 * ```ts
 * Console.dirxml(document.body); // logs the element as an XML/HTML tree
 * ```
 * @category output
 */
export const dirxml = /* @__PURE__ */ (() => defaults.dirxml)();

/**
 * Write an error-level message, normally to stderr.
 *
 * @param args - Values to print, formatted like `console.log`.
 * @example
 * ```ts
 * Console.error("failed to save", new Error("disk full"));
 * ```
 * @category output
 */
export const error = /* @__PURE__ */ (() => defaults.error)();

/**
 * Begin an expanded group; following output is indented until {@link groupEnd}. Prefer
 * {@link withGroup}, which always closes the group.
 *
 * @param args - Optional group label.
 * @example
 * ```ts
 * Console.group("Startup");
 * Console.info("ready");
 * Console.groupEnd();
 * ```
 * @category groups
 */
export const group = /* @__PURE__ */ (() => defaults.group)();

/**
 * Begin a collapsed group (collapsed in environments with a disclosure UI). Pair with {@link groupEnd}.
 *
 * @param args - Optional group label.
 * @example
 * ```ts
 * Console.groupCollapsed("Details");
 * Console.log("hidden until expanded");
 * Console.groupEnd();
 * ```
 * @category groups
 */
export const groupCollapsed = /* @__PURE__ */ (() => defaults.groupCollapsed)();

/**
 * End the innermost group opened by {@link group} or {@link groupCollapsed}.
 *
 * @example
 * ```ts
 * Console.groupEnd();
 * ```
 * @category groups
 */
export const groupEnd = /* @__PURE__ */ (() => defaults.groupEnd)();

/**
 * Write an info-level message, normally to stdout.
 *
 * @param args - Values to print, formatted like `console.log`.
 * @example
 * ```ts
 * Console.info("listening on", 8080);
 * ```
 * @category output
 */
export const info = /* @__PURE__ */ (() => defaults.info)();

/**
 * Write values to stdout, separated by spaces and formatted like `util.format`.
 *
 * @param args - Values to print.
 * @example
 * ```ts
 * Console.log("total:", 42);
 * ```
 * @category output
 */
export const log = /* @__PURE__ */ (() => defaults.log)();

/**
 * Display an array or object as a table. Pass column names to show only those columns.
 *
 * @param data - Rows to display (an array or object of rows).
 * @param properties - Column names to include. Omit to show all.
 * @example
 * ```ts
 * Console.table([{ id: 1, name: "Ada" }], ["name"]);
 * ```
 * @category output
 */
export const table = /* @__PURE__ */ (() => defaults.table)();

/**
 * Start a labeled timer. Pair with {@link timeEnd}, or use {@link withTime} to time a callback.
 *
 * @param label - Timer name. Defaults to `"default"`.
 * @example
 * ```ts
 * Console.time("load");
 * ```
 * @category timers
 */
export const time = /* @__PURE__ */ (() => defaults.time)();

/**
 * Print the elapsed time for a labeled timer and stop it.
 *
 * @param label - Timer name. Defaults to `"default"`.
 * @example
 * ```ts
 * Console.timeEnd("load"); // "load: 12.3ms"
 * ```
 * @category timers
 */
export const timeEnd = /* @__PURE__ */ (() => defaults.timeEnd)();

/**
 * Print the elapsed time for a labeled timer without stopping it.
 *
 * @param label - Timer name. Defaults to `"default"`.
 * @param args - Extra values printed after the time.
 * @example
 * ```ts
 * Console.timeLog("load", "step 1 done");
 * ```
 * @category timers
 */
export const timeLog = /* @__PURE__ */ (() => defaults.timeLog)();

/**
 * Print a stack trace labeled with the given message.
 *
 * @param args - Message parts printed before the trace.
 * @example
 * ```ts
 * Console.trace("unexpected state");
 * ```
 * @category output
 */
export const trace = /* @__PURE__ */ (() => defaults.trace)();

/**
 * Write a warning-level message, normally to stderr.
 *
 * @param args - Values to print, formatted like `console.log`.
 * @example
 * ```ts
 * Console.warn("deprecated option used");
 * ```
 * @category output
 */
export const warn = /* @__PURE__ */ (() => defaults.warn)();

/**
 * Run work inside a group. The group closes on return, throw, resolution or rejection.
 * @param work - Synchronous callback or promise-producing task.
 * @param options - Group label and collapsed state.
 * @returns The callback result. Callback failures become Panics.
 * @example
 * ```ts
 * Console.withGroup(() => Console.log("saved"), { label: "Report", collapsed: true });
 * ```
 * @category scopes
 */
export function withGroup<T>(work: () => T, options?: GroupOptions): T;
export function withGroup(options?: GroupOptions): <T>(work: () => T) => T;
export function withGroup<T>(first?: GroupOptions | (() => T), options?: GroupOptions) {
  if (typeof first === "function") return defaults.withGroup(first, options);
  return <A>(work: () => A) => defaults.withGroup(work, first);
}

/**
 * Measure work through completion, including asynchronous failures.
 * @param work - Synchronous callback or promise-producing task.
 * @param label - Timer name. Use distinct labels for overlapping tasks.
 * @returns The callback result. Callback failures become Panics.
 * @example
 * ```ts
 * await Console.withTime(async () => 42, "answer"); // 42
 * ```
 * @category scopes
 */
export function withTime<T>(work: () => T, label?: string): T;
export function withTime(label?: string): <T>(work: () => T) => T;
export function withTime<T>(first?: string | (() => T), label?: string) {
  if (typeof first === "function") return defaults.withTime(first, label);
  return <A>(work: () => A) => defaults.withTime(work, first);
}
