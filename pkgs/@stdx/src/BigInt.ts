/**
 * Integer helpers for `bigint`: absolute value, greatest common divisor, least common multiple,
 * powers of ten and division with an explicit rounding mode. For `number`, see `Num`.
 * Every operation is exact. A zero divisor or a negative exponent is a caller bug and throws `Panic`.
 *
 * `BigInt` shadows the global function. When you need both, import it under another name:
 * `import { BigInt as BigInts } from "@d4ario0/stdx"`.
 *
 * @example
 * ```ts
 * import { BigInt } from "@d4ario0/stdx";
 *
 * BigInt.gcd(-54n, 24n);              // 6n
 * BigInt.divide(7n, 2n, "halfEven");  // 4n
 * BigInt.divide(-7n, 2n, "floor");    // -4n
 * ```
 * @module
 */
import { Panic } from "./_internal/panic.ts";

/**
 * How to pick an integer when a quotient is not exact. The `java.math.RoundingMode` names, plus
 * `halfCeil` and `halfFloor`.
 *
 * - `down`: toward zero, like the native `/`.
 * - `up`: away from zero.
 * - `floor`: toward negative infinity.
 * - `ceil`: toward positive infinity.
 * - `halfUp`: to the nearest integer, ties away from zero.
 * - `halfDown`: to the nearest integer, ties toward zero.
 * - `halfEven`: to the nearest integer, ties to the even neighbour (banker's rounding).
 * - `halfCeil`: to the nearest integer, ties toward positive infinity.
 * - `halfFloor`: to the nearest integer, ties toward negative infinity.
 *
 * @category rounding
 */
export type Rounding =
  | "down"
  | "up"
  | "floor"
  | "ceil"
  | "halfUp"
  | "halfDown"
  | "halfEven"
  | "halfCeil"
  | "halfFloor";

/**
 * Absolute value. `Math.abs` does not accept `bigint`.
 *
 * @param n - Any bigint.
 * @returns `n` without its sign.
 * @example
 * ```ts
 * BigInt.abs(-5n); // 5n
 * ```
 * @category arithmetic
 */
export const abs = (n: bigint): bigint => (n < 0n ? -n : n);

/**
 * Greatest common divisor, by the Euclidean algorithm.
 *
 * @param a - Any bigint.
 * @param b - Any bigint.
 * @returns The non-negative greatest common divisor of `|a|` and `|b|`. `gcd(0n, 0n)` is `0n`.
 * @example
 * ```ts
 * BigInt.gcd(-54n, 24n); // 6n
 * ```
 * @category arithmetic
 */
export function gcd(a: bigint, b: bigint): bigint {
  a = abs(a);
  b = abs(b);
  while (b) [a, b] = [b, a % b];
  return a;
}

/**
 * Least common multiple.
 *
 * @param a - Any bigint.
 * @param b - Any bigint.
 * @returns The non-negative least common multiple of `|a|` and `|b|`, or `0n` if either is zero.
 * @example
 * ```ts
 * BigInt.lcm(6n, -8n); // 24n
 * ```
 * @category arithmetic
 */
export const lcm = (a: bigint, b: bigint): bigint =>
  a === 0n || b === 0n ? 0n : abs((a / gcd(a, b)) * b);

/**
 * Ten to a power, for scaling decimal coefficients.
 *
 * @param exponent - A non-negative safe integer.
 * @returns `10n ** exponent`.
 * @throws `Panic` when `exponent` is negative or not a safe integer.
 * @example
 * ```ts
 * BigInt.pow10(3); // 1000n
 * ```
 * @category arithmetic
 */
export function pow10(exponent: number): bigint {
  if (!Number.isSafeInteger(exponent) || exponent < 0)
    throw new Panic(`BigInt.pow10: exponent must be a non-negative safe integer, got ${exponent}`, undefined);
  return 10n ** globalThis.BigInt(exponent);
}

/**
 * Divide and round the exact quotient to an integer. The native `/` always rounds `"down"`.
 *
 * @param numerator - Any bigint.
 * @param denominator - Any nonzero bigint, of either sign.
 * @param rounding - Which neighbour to pick when the quotient is not exact. See {@link Rounding}.
 * @returns The rounded quotient. Exact quotients are returned unchanged in every mode.
 * @throws `Panic` when `denominator` is zero.
 * @example
 * ```ts
 * BigInt.divide(7n, 2n, "halfEven");   // 4n
 * BigInt.divide(5n, 2n, "halfEven");   // 2n
 * BigInt.divide(-5n, 2n, "halfCeil");  // -2n
 * BigInt.divide(-7n, 2n, "floor");     // -4n
 * ```
 * @category rounding
 */
export function divide(numerator: bigint, denominator: bigint, rounding: Rounding): bigint {
  if (denominator === 0n) throw new Panic("BigInt.divide: division by zero", undefined);
  const q = numerator / denominator;
  const r = numerator % denominator;
  if (r === 0n) return q;
  // The exact quotient lies strictly between q and q + sign.
  const sign = numerator < 0n !== denominator < 0n ? -1n : 1n;
  switch (rounding) {
    case "down": return q;
    case "up": return q + sign;
    case "floor": return sign < 0n ? q - 1n : q;
    case "ceil": return sign > 0n ? q + 1n : q;
  }
  const twice = 2n * abs(r);
  const half = abs(denominator);
  if (twice > half) return q + sign;
  if (twice < half) return q;
  switch (rounding) {
    case "halfUp": return q + sign;
    case "halfDown": return q;
    case "halfCeil": return sign > 0n ? q + 1n : q;
    case "halfFloor": return sign < 0n ? q - 1n : q;
    case "halfEven": return q % 2n === 0n ? q : q + sign;
  }
}
