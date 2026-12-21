/**
 * Check whether a value is a native error, including errors from another realm (an iframe,
 * `node:vm`, some worker setups) where `instanceof Error` is `false`. Uses `Error.isError` when the
 * runtime has it. The fallback also accepts cross-realm errors by their `[object Error]` tag, which
 * a `Symbol.toStringTag` can spoof.
 *
 * @example
 * ```ts
 * import { isError } from "@d4ario0/stdx";
 *
 * isError(new TypeError("x")); // true
 * isError({ name: "Error", message: "x" }); // false
 * ```
 * @category inspection
 */
export const isError: (value: unknown) => value is Error = /* @__PURE__ */ (() => {
  // Declared locally so consumers do not need lib es2026 to compile this file.
  const native = (Error as { isError?: (value: unknown) => boolean }).isError;
  return native
    ? (value: unknown): value is Error => native(value)
    : (value: unknown): value is Error =>
      value instanceof Error || Object.prototype.toString.call(value) === "[object Error]";
})();

/**
 * A JSON-ready view of an error: its own enumerable fields (`_tag` and the payload of a tagged
 * error, `code` of a Node system error), then `name`, `message`, `stack` and `cause`. An error
 * cause is serialized the same way, recursively; a cause already seen in the chain becomes
 * `"[Circular]"`. Other causes pass through for `JSON.stringify` to handle.
 */
export function errorToJSON(error: Error, seen: Set<Error> = new Set()): Record<string, unknown> {
  seen.add(error);
  const { name, message, stack, cause } = error;
  return {
    ...Object.fromEntries(Object.entries(error)),
    name,
    message,
    stack,
    cause: isError(cause) ? (seen.has(cause) ? "[Circular]" : errorToJSON(cause, seen)) : cause,
  };
}
