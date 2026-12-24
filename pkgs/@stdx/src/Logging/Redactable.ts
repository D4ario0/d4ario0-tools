/**
 * Let a type decide what appears in logs. A class that defines a `Redactable.symbol` method is
 * replaced by that method's result wherever the logging formatters write it: JSON, logfmt, pretty
 * text, browser console arguments and `{name}` message fields. Use it for types that hold
 * secrets or personal data, so a field added later does not leak by default.
 *
 * Use {@link Redacted} for one secret value you hold, and `Redactable` for a type of your own.
 * A hook that throws, or keeps returning redactable values, is replaced by `[Redacted]`: a
 * failing hook never falls back to the original value. `Sink.memory` keeps the raw record for
 * tests, so redaction happens when a record is formatted, not when it is created.
 *
 * @example
 * ```ts
 * import { Logging, Redactable } from "@d4ario0/stdx";
 *
 * class User implements Redactable.Redactable {
 *   id = "u1";
 *   email = "a@example.com";
 *   password = "hunter2";
 *   [Redactable.symbol]() {
 *     return { id: this.id };
 *   }
 * }
 *
 * const record = Logging.LogRecord.make({ message: "signed in", logLevel: "info", fields: { user: new User() } });
 * Logging.Formatter.json(record);
 * // {"timestamp":"2026-…","level":"INFO","message":"signed in","user":{"id":"u1"}}
 * ```
 * @module
 */

/**
 * The key of the method that returns what to log instead of the value.
 *
 * @category protocol
 */
export const symbol: unique symbol = /* @__PURE__ */ Symbol.for("@d4ario0/stdx/Redactable");

/**
 * A value that chooses its own log representation. The method returns any value, which is
 * formatted like any other, and may itself be redactable.
 *
 * @category protocol
 */
export interface Redactable {
  [symbol](): unknown;
}

/**
 * Whether a value defines the {@link symbol} method.
 *
 * @category inspection
 */
export const isRedactable = (value: unknown): value is Redactable =>
  value !== null && (typeof value === "object" || typeof value === "function") &&
  typeof (value as Partial<Redactable>)[symbol] === "function";

const placeholder = "[Redacted]";
const limit = 8;

/**
 * Replace a redactable value by what its method returns, repeatedly, up to 8 levels. A value
 * that is not redactable is returned as it is. A method that throws, or a chain that does not
 * end, gives `"[Redacted]"`.
 *
 * @example
 * ```ts
 * Redactable.resolve({ ok: true }); // { ok: true }
 * ```
 * @category inspection
 */
export function resolve(value: unknown): unknown {
  let current = value;
  for (let i = 0; i < limit; i++) {
    if (!isRedactable(current)) return current;
    try {
      current = current[symbol]();
    } catch {
      return placeholder;
    }
  }
  return isRedactable(current) ? placeholder : current;
}
