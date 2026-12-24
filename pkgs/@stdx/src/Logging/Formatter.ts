/**
 * Turn a record into output without writing it. Pick the shape that fits the destination:
 *
 * - `structured`: a JSON-compatible object (bigints and symbols become strings, cycles `"[Circular]"`, and
 *   errors keep `name`, `message`, `stack` and `cause`), for custom sinks.
 * - `json`: that object as one JSON line.
 * - `logFmt`: one line of `key=value` pairs for log processors.
 *
 * `structured`, `json`, `logFmt` and `simple` write fields next to `timestamp`, `level` and `message`.
 * A field named after one of those (`timestamp`, `level`, `category`, `message`, `cause`) is written
 * as `fields.<name>` so it cannot overwrite them.
 * - `simple`: labeled text for people; like logfmt, but object values are written as bare JSON.
 * - `pretty`: a human-readable formatter you configure with options. ANSI colors are opt-in.
 * - `browserArgs`: arguments for `console.log` that keep objects inspectable in browser dev tools.
 *
 * Formatters print `Redacted` and `Redactable` values as their replacement. Key-based masking is
 * `Logger.configure`'s `redact` setting.
 *
 * @example
 * ```ts
 * import { Logging } from "@d4ario0/stdx";
 *
 * const record = Logging.LogRecord.make({ message: "Ready", logLevel: "info" });
 * Logging.Formatter.structured(record).message; // "Ready"
 * ```
 *
 * @module
 */
import { isRedacted } from "./Redacted.ts";
import { isRedactable, resolve } from "./Redactable.ts";
import { rewrite } from "../_internal/log/rewrite.ts";
import type { LogRecord, Options } from "./LogRecord.ts";
import { isError } from "../Data/TaggedErrors.ts";
import { Result } from "../Result.ts";

/**
 * A synchronous rendering function.
 *
 * @category types
 */
export type Formatter<Output = string> = (record: LogRecord) => Output;

// Copy data properties only. Avoid invoking accessors or toJSON on logged objects.
function snapshot(value: unknown, path = new WeakSet<object>(), depth = 0): unknown {
  if (typeof value === "bigint" || typeof value === "symbol" || typeof value === "function") return String(value);
  if (typeof value === "number" && !Number.isFinite(value)) return String(value);
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return value;
  if (isRedacted(value)) return value.toString();
  if (path.has(value)) return "[Circular]";
  if (depth >= 32) return "[MaxDepth]";
  path.add(value);
  try {
    const visit = (item: unknown) => snapshot(item, path, depth + 1);
    function property(key: string) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor && "value" in descriptor ? visit(descriptor.value) : "[Accessor]";
    }
    if (isRedactable(value)) return visit(resolve(value));
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : "Invalid Date";
    // A tagged error's `_tag` and payload are own fields; keep them next to the native ones.
    if (isError(value)) return {
      name: value.name, message: value.message,
      ...Object.fromEntries(payloadKeys(value).map(key => [key, property(key)])),
      stack: value.stack,
      ...(value.cause === undefined ? {} : { cause: visit(value.cause) }),
    };
    // Log what the result holds, not the class internals.
    if (Result.isResult(value)) return value.ok ? { ok: true, value: visit(value.value) } : { ok: false, error: visit(value.error) };
    if (value instanceof Map) return Array.from(value, ([k, v]) => [visit(k), visit(v)]);
    if (value instanceof Set) return Array.from(value, visit);
    if (Array.isArray(value)) return Array.from({ length: value.length }, (_, i) => property(String(i)));
    return Object.fromEntries(Object.keys(value).map(key => [key, property(key)]));
  } finally {
    path.delete(value);
  }
}

const native = new Set(["name", "message", "stack", "cause"]);
// Own enumerable fields of an error other than the native ones: `_tag` and the payload of a
// tagged error, `code` of a Node system error.
const payloadKeys = (error: Error) => Object.keys(error).filter(key => !native.has(key));

const display = (value: unknown): string => typeof value === "string" ? value : JSON.stringify(value);

const reserved = new Set(["timestamp", "level", "category", "message", "cause"]);

/**
 * A record as JSON-compatible data: the reserved keys, then one key per field.
 *
 * @category types
 */
export interface Structured {
  readonly timestamp: string;
  readonly level: string;
  readonly category?: string[];
  readonly message: unknown;
  readonly cause?: unknown;
  readonly [field: string]: unknown;
}

/**
 * Convert an entry into a JSON-compatible record. Fields sit next to the reserved keys; a field
 * named `timestamp`, `level`, `category`, `message` or `cause` is written as `fields.<name>`.
 * Bigints and symbols become strings, cycles become `"[Circular]"`. `Error` values keep `name`,
 * `message`, their own fields (a tagged error's `_tag` and payload), `stack` and `cause`. A
 * `Result` becomes `{ ok: true, value }` or `{ ok: false, error }`.
 *
 * @example
 * ```ts
 * Formatter.structured({ logLevel: "info", message: "saved", fields: { rows: 4, level: "db" } });
 * // { timestamp: "2026-…", level: "INFO", message: "saved", rows: 4, "fields.level": "db" }
 * ```
 *
 * @category formatting
 */
export const structured = (entry: Options): Structured => {
  const data = snapshot(entry.fields ?? {}) as Record<string, unknown>;
  // fromEntries defines own properties, so a "__proto__" field stays a field.
  const fields = Object.fromEntries(Object.entries(data).map(([key, value]) => [reserved.has(key) ? "fields." + key : key, value]));
  return {
    timestamp: (entry.date ?? new Date()).toISOString(),
    level: entry.logLevel.toUpperCase(),
    ...(entry.category?.length ? { category: [...entry.category] } : {}),
    message: snapshot(entry.message),
    ...(entry.cause === undefined ? {} : { cause: snapshot(entry.cause) }),
    ...fields,
  };
};

/**
 * Format a single JSON line without a trailing newline.
 * @example
 * ```ts
 * const line = Formatter.json({ message: { count: 2n }, logLevel: "info" });
 * // {"timestamp":"2026-…","level":"INFO","message":{"count":"2"}}
 * JSON.parse(line).message.count; // "2", bigint values are written as strings
 * ```
 * @category formatting
 */
export const json = (entry: Options) => JSON.stringify(structured(entry));

function line(entry: Options, compact: boolean) {
  const parts: string[] = [];
  function append(key: string, value: unknown) {
    const text = display(value);
    const label = key.replace(/[\s="\\\x00-\x1f]/g, "_") || "_";
    if (!compact && typeof value === "object" && value !== null) {
      parts.push(label + "=" + text);
      return;
    }
    parts.push(label + "=" + (/^[^\s="\\\x00-\x1f]+$/.test(text) ? text : JSON.stringify(text)));
  }
  // Reserved keys come first, and a field can never be named `category`.
  for (const [key, value] of Object.entries(structured(entry))) append(key, key === "category" ? (value as string[]).join(".") : value);
  return parts.join(" ");
}

/**
 * Format one line of logfmt (`key=value` pairs). Fields follow the reserved keys; see {@link structured} for name clashes.
 *
 * @example
 * ```ts
 * Formatter.logFmt({ logLevel: "warn", message: "slow request", fields: { ms: 250 } });
 * // timestamp=2026-… level=WARN message="slow request" ms=250
 * ```
 *
 * @category formatting
 */
export const logFmt = (entry: Options) => line(entry, true);
/**
 * Format labeled text for people reading logs. Like logfmt, except that object values are written as bare JSON instead of a quoted string.
 *
 * @example
 * ```ts
 * Formatter.simple({ logLevel: "info", message: "saved", fields: { rows: 4 } });
 * // timestamp=2026-… level=INFO message=saved rows=4
 * ```
 *
 * @category formatting
 */
export const simple = (entry: Options) => line(entry, false);

const colors = { trace: 90, debug: 36, info: 32, warn: 33, error: 31, fatal: 35 } as const;

/**
 * Human-readable text options.
 *
 * @category configuration
 */
export interface PrettyOptions {
  /**
   * Color the level with ANSI codes. `"auto"` (the default) colors when standard output is a
   * terminal and `NO_COLOR` is not set, which needs a runtime with `process.stdout`.
   */
  readonly colors?: boolean | "auto";
  readonly formatDate?: (date: Date) => string;
}

// Portable on purpose: reads `process` only if the runtime has one, and never imports `node:*`.
function terminal(): boolean {
  const proc = (globalThis as { process?: { stdout?: { isTTY?: boolean }; env?: Record<string, string | undefined> } }).process;
  return proc?.stdout?.isTTY === true && !proc.env?.NO_COLOR;
}

const indent = (text: string) => text.split("\n").map(line => "    " + line).join("\n");

/**
 * Build a human-readable text formatter: one line per message, with fields as JSON at the end.
 * An error in a field, or as the cause, is printed below the line with its stack, so it reads
 * the way the runtime would print it. Its own fields (a tagged error's payload) follow its header
 * line, and each error in its `cause` chain follows as `Caused by:`.
 *
 * @example
 * ```ts
 * const format = Formatter.pretty({ colors: false, formatDate: () => "12:00:00" });
 * format({ logLevel: "error", message: "Upload failed", fields: { file: "a.png", error: new Error("disk full") } });
 * // 12:00:00 [ERROR] Upload failed {"file":"a.png"}
 * //     Error: disk full
 * //         at …
 * ```
 * @category formatting
 */
export function pretty(options: PrettyOptions = {}) {
  const color = options.colors === true || ((options.colors ?? "auto") === "auto" && terminal());
  return (entry: Options) => {
    const errors: Error[] = [];
    const fields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entry.fields ?? {})) {
      if (isError(value)) errors.push(value);
      // defineProperty, not assignment: a "__proto__" field must stay a field.
      else Object.defineProperty(fields, key, { value, enumerable: true, writable: true, configurable: true });
    }
    if (isError(entry.cause)) errors.push(entry.cause);
    const [prefix, ...args] = parts({ ...entry, fields, cause: isError(entry.cause) ? undefined : entry.cause }, options, color);
    const line = prefix + " " + args.map(arg => display(snapshot(arg))).join(" ");
    return [line, ...errors.map(error => indent(describe(error)))].join("\n");
  };
}

// The stack with the error's own fields after its header line, then each error cause as
// "Caused by:", the way the runtime prints a chain.
function describe(error: Error): string {
  const blocks: string[] = [];
  const seen = new Set<Error>();
  for (let current: unknown = error; isError(current) && !seen.has(current) && seen.size < 8; current = current.cause) {
    seen.add(current);
    const head = current.message ? `${current.name}: ${current.message}` : current.name;
    const keys = payloadKeys(current).filter(key => !(key === "_tag" && (current as Error & { _tag: unknown })._tag === (current as Error).name));
    // snapshot reads data properties only, so a getter on the error never runs.
    const data = snapshot(current) as Record<string, unknown>;
    const fields = keys.length ? " " + display(Object.fromEntries(keys.map(key => [key, data[key]]))) : "";
    const stack = current.stack ?? head;
    // V8 starts the stack with "Name: message", or "Name: " for an empty message; other engines
    // have no header line, so print ours above the frames.
    const header = [`${current.name}: ${current.message}`, current.name].find(h => stack.startsWith(h));
    const text = head + fields + (header === undefined ? "\n" + stack : stack.slice(header.length));
    blocks.push(blocks.length ? "Caused by: " + text : text);
  }
  return blocks.join("\n");
}

/**
 * Console arguments that keep browser objects inspectable.
 *
 * @category formatting
 */
export function browserArgs(entry: Options, options: PrettyOptions = {}) {
  const [prefix, ...args] = parts(entry, options, false);
  return [prefix, ...args.map(arg => rewrite(arg, { redactables: true }))];
}

function parts(entry: Options, options: PrettyOptions, color: boolean): [string, ...unknown[]] {
  const date = entry.date ?? new Date();
  const time = options.formatDate ? options.formatDate(date) : date.toISOString();
  const level = entry.logLevel.toUpperCase();
  const label = color ? `\x1b[${colors[entry.logLevel]}m${level}\x1b[0m` : level;
  const category = entry.category?.length ? " [" + entry.category.join(".") + "]" : "";
  const args = [entry.message];
  if (entry.cause !== undefined) args.push(entry.cause);
  if (entry.fields && Object.keys(entry.fields).length) args.push(entry.fields);
  return [time + " [" + label + "]" + category, ...args];
}
