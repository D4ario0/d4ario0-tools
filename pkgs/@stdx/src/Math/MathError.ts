/**
 * The one error of the `Math` modules. Every failure carries a `kind` that says what went wrong, so a
 * caller can branch on it without parsing the message:
 *
 * - `DivisionByZero`: the divisor was zero (`Rational.make(1n, 0n)`).
 * - `Parse`: text was not a valid number (`BigDecimal.parse("x")`).
 * - `InvalidInput`: an argument was outside its domain, such as a non-finite number or a bad scale.
 * - `EmptyInput`: the operation needed more values than it received, such as statistics over no data.
 *
 * The `_tag` is `"Math.MathError"`.
 *
 * @example
 * ```ts
 * import { BigDecimal, Rational } from "@d4ario0/stdx";
 *
 * const zero = Rational.make(1n, 0n);
 * if (!zero.ok) zero.error.kind; // "DivisionByZero"
 *
 * const text = BigDecimal.parse("x");
 * if (!text.ok) text.error.kind; // "Parse"
 * ```
 *
 * @module
 */
import { TaggedError } from "../Data/TaggedErrors.ts";

/**
 * An operation could not produce a result for its input.
 *
 * - `DivisionByZero`: the divisor was zero.
 * - `Parse`: text was not a valid number.
 * - `InvalidInput`: an argument was outside its domain, such as a non-finite number or a bad scale.
 * - `EmptyInput`: the operation received fewer values than required.
 *
 * @category errors
 */
export class MathError extends /* @__PURE__ */ TaggedError("Math.MathError")<{
  kind: "DivisionByZero" | "Parse" | "InvalidInput" | "EmptyInput";
  message: string;
}> {}
