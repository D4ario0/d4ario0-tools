/**
 * Parse decimal text, add, subtract and multiply exactly, or divide to a chosen precision.
 * Use `fromNumber` for a finite JavaScript number and `parse` to preserve the original digits.
 *
 * Values represent `coefficient × 10^-scale`. Trailing zeros are removed so equal values
 * compare structurally equal.
 *
 * @example
 * ```ts
 * import { BigDecimal } from "@d4ario0/stdx";
 *
 * const price = BigDecimal.parse("19.99").getOrThrow();
 * const total = price.mul(BigDecimal.fromInt(3n)).map(p => p.add(BigDecimal.parse("0.03").getOrThrow()));
 * total.map(t => t.toString()); // Ok("60")
 * ```
 * @module
 */
import { Result } from "../Result.ts";
import * as Data from "../Data/index.ts";
import { MathError } from "./MathError.ts";
import { abs, divide, pow10, type Rounding } from "../BigInt.ts";

export type { Rounding };

const MAX_EXPONENT = 100_000;

/**
 * An immutable decimal number. Build one with {@link make}, {@link parse} or {@link fromNumber}.
 * @category types
 */
export class BigDecimal extends Data.Class<{ coefficient: bigint; scale: number }> {
  /** The value `0`. */
  static get zero(): BigDecimal {
    return zero;
  }
  /** The value `1`. */
  static get one(): BigDecimal {
    return one;
  }
  /** Create `coefficient × 10^-scale`. See {@link make}. */
  static make(coefficient: bigint, scale = 0): Result<BigDecimal, MathError> {
    return make(coefficient, scale);
  }
  /** Parse decimal text exactly. See {@link parse}. */
  static parse(text: string): Result<BigDecimal, MathError> {
    return parse(text);
  }
  /** Convert an integer. A `bigint` always succeeds. See {@link fromInt}. */
  static fromInt(value: bigint): BigDecimal;
  static fromInt(value: number): Result<BigDecimal, MathError>;
  static fromInt(value: bigint | number): BigDecimal | Result<BigDecimal, MathError> {
    return typeof value === "bigint" ? fromInt(value) : fromInt(value);
  }
  /** Convert a finite number using its shortest spelling. See {@link fromNumber}. */
  static fromNumber(value: number): Result<BigDecimal, MathError> {
    return fromNumber(value);
  }
  /** Add values exactly. See {@link sum}. */
  static sum(values: Iterable<BigDecimal>): BigDecimal {
    return sum(values);
  }

  /** Add without rounding. */
  add(other: BigDecimal): BigDecimal {
    const [a, b, scale] = align(this, other);
    return build(a + b, scale);
  }

  /** Subtract `other` without rounding. */
  sub(other: BigDecimal): BigDecimal {
    const [a, b, scale] = align(this, other);
    return build(a - b, scale);
  }

  /**
   * Multiply without rounding. Check the sum of the operand scales before normalization.
   * @returns The product, or `InvalidInput` if that scale leaves ±100000. Normalization stops at scale -100000.
   */
  mul(other: BigDecimal): Result<BigDecimal, MathError> {
    const scale = this.scale + other.scale;
    return validScale(scale) ? Result.ok(build(this.coefficient * other.coefficient, scale)) : invalid("scale", scale);
  }

  /**
   * Divide and round to `scale` fractional digits.
   *
   * @param options.scale - Fractional digits kept in the result. May be negative to round to tens, hundreds and so on.
   * @param options.rounding - Defaults to `"halfEven"`.
   * @returns The rounded quotient, `DivisionByZero` for a zero divisor or `InvalidInput` for an invalid scale.
   * @example
   * ```ts
   * const one = BigDecimal.fromInt(1n);
   * one.div(BigDecimal.fromInt(3n), { scale: 4 }).getOrThrow().toString(); // "0.3333"
   * ```
   */
  div(other: BigDecimal, options: { scale: number; rounding?: Rounding }): Result<BigDecimal, MathError> {
    const { scale, rounding = "halfEven" } = options;
    if (!Number.isSafeInteger(scale) || Math.abs(scale) > MAX_EXPONENT) {
      return invalid("scale", scale);
    }
    if (other.coefficient === 0n) {
      return Result.error(new MathError({ kind: "DivisionByZero", message: "Division by zero" }));
    }
    const shift = scale + other.scale - this.scale;
    const numerator = shift >= 0 ? this.coefficient * pow10(shift) : this.coefficient;
    const denominator = shift >= 0 ? other.coefficient : other.coefficient * pow10(-shift);
    return Result.ok(build(divide(numerator, denominator, rounding), scale));
  }

  /**
   * Round to `scale` fractional digits. A negative scale rounds to tens, hundreds and so on.
   * A value with fewer digits is returned unchanged.
   *
   * @returns The rounded value, or `InvalidInput` if `scale` is not an integer within ±100000.
   * @example
   * ```ts
   * BigDecimal.parse("2.675").flatMap(d => d.round(2)); // Ok(2.68)
   * ```
   */
  round(scale: number, rounding: Rounding = "halfEven"): Result<BigDecimal, MathError> {
    return validScale(scale) ? Result.ok(roundTo(this, scale, rounding)) : invalid("scale", scale);
  }

  /** Flip the sign. */
  neg(): BigDecimal {
    return build(-this.coefficient, this.scale);
  }

  /** Return the magnitude. */
  abs(): BigDecimal {
    return this.coefficient < 0n ? this.neg() : this;
  }

  /** Return `-1` for negative values, `0` for zero or `1` for positive values. */
  sign(): -1 | 0 | 1 {
    return this.coefficient < 0n ? -1 : this.coefficient > 0n ? 1 : 0;
  }

  /** Check whether the coefficient is zero. */
  isZero(): boolean {
    return this.coefficient === 0n;
  }

  /** Order two values. `-1` if this is smaller, `1` if larger, `0` if equal. */
  compare(other: BigDecimal): -1 | 0 | 1 {
    const [a, b] = align(this, other);
    return a < b ? -1 : a > b ? 1 : 0;
  }

  /** The nearest `number`. Large or very precise values lose precision. */
  toNumber(): number {
    return Number(this.toString());
  }

  /** Format without an exponent or redundant fractional zeros, as in `"0.05"` or `"1200"`. */
  toString(): string {
    return render(this.coefficient, this.scale);
  }

  /**
   * Format with exactly `scale` fractional digits, treating a negative scale as zero.
   *
   * @returns The text, or `InvalidInput` if `scale` is not an integer within ±100000.
   * @example
   * ```ts
   * BigDecimal.parse("2.5").map(d => d.toFixed(2)); // Ok("2.50")
   * ```
   */
  toFixed(scale: number, rounding: Rounding = "halfEven"): Result<string, MathError> {
    if (!validScale(scale)) return invalid("scale", scale);
    const digits = Math.max(scale, 0);
    const r = roundTo(this, digits, rounding);
    return Result.ok(render(r.coefficient * pow10(digits - r.scale), digits));
  }

  /** Serialize as a decimal string to avoid floating-point conversion. */
  toJSON(): string {
    return this.toString();
  }
}

const validScale = (scale: number) => Number.isSafeInteger(scale) && Math.abs(scale) <= MAX_EXPONENT;

/** Normalize without validating. Callers validate any scale a user supplied. */
function build(coefficient: bigint, scale: number): BigDecimal {
  if (coefficient === 0n) return zero;
  while (scale > -MAX_EXPONENT && coefficient % 10n === 0n) {
    coefficient /= 10n;
    scale--;
  }
  return new BigDecimal({ coefficient, scale });
}

function roundTo(value: BigDecimal, scale: number, rounding: Rounding): BigDecimal {
  if (value.scale <= scale) return value;
  return build(divide(value.coefficient, pow10(value.scale - scale), rounding), scale);
}

function invalid(name: string, value: unknown): Result<never, MathError> {
  return Result.error(new MathError({ kind: "InvalidInput", message: "Invalid " + name + ": " + String(value) }));
}

function render(coefficient: bigint, scale: number): string {
  if (coefficient === 0n) return scale > 0 ? "0." + "0".repeat(scale) : "0";
  const sign = coefficient < 0n ? "-" : "";
  const digits = abs(coefficient).toString();
  if (scale <= 0) return sign + digits + "0".repeat(-scale);
  const padded = digits.padStart(scale + 1, "0");
  return sign + padded.slice(0, -scale) + "." + padded.slice(-scale);
}

/** Bring two values to a common scale. */
function align(a: BigDecimal, b: BigDecimal): [bigint, bigint, number] {
  const scale = Math.max(a.scale, b.scale);
  return [a.coefficient * pow10(scale - a.scale), b.coefficient * pow10(scale - b.scale), scale];
}

/**
 * Create `coefficient × 10^-scale`. Trailing zeros are removed down to scale -100000, so `make(100n, 2)` equals `make(1n)`.
 *
 * @returns The decimal, or `InvalidInput` if `scale` is not an integer within ±100000.
 * @example
 * ```ts
 * BigDecimal.make(1999n, 2); // Ok(19.99)
 * ```
 * @category construction
 */
export function make(coefficient: bigint, scale = 0): Result<BigDecimal, MathError> {
  return validScale(scale) ? Result.ok(build(coefficient, scale)) : invalid("scale", scale);
}

/**
 * The value `0`.
 * @category constants
 */
export const zero: BigDecimal = /* @__PURE__ */ new BigDecimal({ coefficient: 0n, scale: 0 });
/**
 * The value `1`.
 * @category constants
 */
export const one: BigDecimal = /* @__PURE__ */ build(1n, 0);

/**
 * Convert an integer to an exact decimal. A `bigint` always succeeds.
 * A `number` must be a safe integer, otherwise the result is `InvalidInput`.
 * @example
 * ```ts
 * BigDecimal.fromInt(3n).toString(); // "3"
 * BigDecimal.fromInt(1.5);           // Err(InvalidInput)
 * ```
 * @category conversion
 */
export function fromInt(value: bigint): BigDecimal;
export function fromInt(value: number): Result<BigDecimal, MathError>;
export function fromInt(value: bigint | number): BigDecimal | Result<BigDecimal, MathError> {
  if (typeof value === "bigint") return build(value, 0);
  return Number.isSafeInteger(value) ? Result.ok(build(BigInt(value), 0)) : invalid("integer", value);
}

/**
 * Parse decimal text, optionally signed and with an exponent. No whitespace, no `NaN` or `Infinity`.
 *
 * @returns The exact decimal, or `Parse` for malformed text or a scale outside ±100000.
 * @example
 * ```ts
 * BigDecimal.parse("-1.50e2").getOrThrow().toString(); // "-150"
 * ```
 * @category construction
 */
export const parse = /* @__PURE__ */ Result.fn(function* parse(text: string) {
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(text);
  const fail = () => Result.error(new MathError({ kind: "Parse", message: "Invalid decimal: " + text }));
  if (!match) return yield* fail();
  const [, sign, whole = "", fraction1 = "", fraction2 = "", exponent = "0"] = match;
  const fraction = fraction1 || fraction2;
  const power = Number(exponent) - fraction.length;
  if (!Number.isSafeInteger(power) || Math.abs(power) > MAX_EXPONENT) return yield* fail();
  const digits = BigInt(whole + fraction);
  return build(sign === "-" ? -digits : digits, -power);
});

/**
 * Convert a finite number using its shortest round-trip spelling, so `0.1` becomes exactly `0.1`.
 *
 * @returns The decimal, or `InvalidInput` for `NaN` and infinities.
 * @category conversion
 */
export function fromNumber(value: number): Result<BigDecimal, MathError> {
  return Number.isFinite(value) ? parse(String(value)) : invalid("number", value);
}

/**
 * Add values exactly. An empty input gives {@link zero}.
 * @category arithmetic
 */
export function sum(values: Iterable<BigDecimal>): BigDecimal {
  let total = zero;
  for (const value of values) total = total.add(value);
  return total;
}
