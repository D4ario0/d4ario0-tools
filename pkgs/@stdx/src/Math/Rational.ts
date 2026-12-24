/**
 * Parse, add, multiply and compare fractions without rounding. Convert to a decimal
 * only when you need a fixed number of fractional digits.
 *
 * `make` and `parse` reduce fractions to lowest terms with a positive denominator.
 *
 * @example
 * ```ts
 * import { Rational } from "@d4ario0/stdx";
 *
 * const third = Rational.make(1n, 3n).getOrThrow();
 * third.add(third).add(third).toString(); // "1"
 * third.toBigDecimal(4).getOrThrow().toString(); // "0.3333"
 * ```
 * @module
 */
import { Result } from "../Result.ts";
import * as Data from "../Data/index.ts";
import * as BigDecimal from "./BigDecimal.ts";
import { MathError } from "./MathError.ts";
import { abs, divide, gcd, pow10, type Rounding } from "../BigInt.ts";

/**
 * An immutable fraction. Build one with {@link make}, {@link parse} or {@link fromInt}.
 * @category types
 */
export class Rational extends Data.Class<{ numerator: bigint; denominator: bigint }> {
  /** Create `numerator / denominator` in lowest terms. See {@link make}. */
  static make(numerator: bigint, denominator = 1n): Result<Rational, MathError> {
    return make(numerator, denominator);
  }
  /** Parse a fraction or a plain decimal. See {@link parse}. */
  static parse(text: string): Result<Rational, MathError> {
    return parse(text);
  }
  /** Convert an integer. A `bigint` always succeeds. See {@link fromInt}. */
  static fromInt(value: bigint): Rational;
  static fromInt(value: number): Result<Rational, MathError>;
  static fromInt(value: bigint | number): Rational | Result<Rational, MathError> {
    return typeof value === "bigint" ? fromInt(value) : fromInt(value);
  }
  /** Convert a decimal to an exact fraction. See {@link fromBigDecimal}. */
  static fromBigDecimal(value: BigDecimal.BigDecimal): Rational {
    return fromBigDecimal(value);
  }
  /** Add fractions exactly. See {@link sum}. */
  static sum(values: Iterable<Rational>): Rational {
    return sum(values);
  }

  /** Add without rounding. */
  add(other: Rational): Rational {
    return build(
      this.numerator * other.denominator + other.numerator * this.denominator,
      this.denominator * other.denominator,
    );
  }

  /** Subtract `other` without rounding. */
  sub(other: Rational): Rational {
    return this.add(other.neg());
  }

  /** Multiply without rounding. */
  mul(other: Rational): Rational {
    return build(this.numerator * other.numerator, this.denominator * other.denominator);
  }

  /** Divide exactly. A zero divisor gives a `DivisionByZero` {@link MathError}. */
  div(other: Rational): Result<Rational, MathError> {
    if (other.numerator === 0n) return divisionByZero();
    return Result.ok(build(this.numerator * other.denominator, this.denominator * other.numerator));
  }

  /** Return the reciprocal, or `DivisionByZero` for zero. */
  inv(): Result<Rational, MathError> {
    return fromInt(1n).div(this);
  }

  /** Flip the sign. */
  neg(): Rational {
    return new Rational({ numerator: -this.numerator, denominator: this.denominator });
  }

  /** Return the magnitude. */
  abs(): Rational {
    return this.numerator < 0n ? this.neg() : this;
  }

  /** Return `-1` for negative values, `0` for zero or `1` for positive values. */
  sign(): -1 | 0 | 1 {
    return this.numerator < 0n ? -1 : this.numerator > 0n ? 1 : 0;
  }

  /** Check whether the numerator is zero. */
  isZero(): boolean {
    return this.numerator === 0n;
  }

  /** Order two fractions. `-1` if this is smaller, `1` if larger, `0` if equal. */
  compare(other: Rational): -1 | 0 | 1 {
    const a = this.numerator * other.denominator;
    const b = other.numerator * this.denominator;
    return a < b ? -1 : a > b ? 1 : 0;
  }

  /**
   * Round to `scale` fractional digits, using half-even rounding by default.
   * @returns The decimal, or `InvalidInput` if `scale` is not an integer from 0 to 100000.
   * @example
   * ```ts
   * Rational.make(1n, 3n).flatMap(third => third.toBigDecimal(4)); // Ok(0.3333)
   * ```
   */
  toBigDecimal(scale: number, rounding: Rounding = "halfEven"): Result<BigDecimal.BigDecimal, MathError> {
    if (!Number.isSafeInteger(scale) || scale < 0 || scale > 100_000) {
      return Result.error(new MathError({ kind: "InvalidInput", message: "Invalid scale: " + String(scale) }));
    }
    return BigDecimal.make(divide(this.numerator * pow10(scale), this.denominator, rounding), scale);
  }

  /** Convert to a JavaScript number, which may lose precision. */
  toNumber(): number {
    const { numerator: n, denominator: d } = this;
    if (abs(n) <= BigInt(Number.MAX_SAFE_INTEGER) && d <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(n) / Number(d);
    }
    const extra = Math.max(0, d.toString().length - abs(n).toString().length);
    // Only a denominator more than 99,980 digits longer than the numerator fails, and that value underflows to 0.
    const decimal = this.toBigDecimal(20 + extra);
    return decimal.ok ? decimal.value.toNumber() : 0;
  }

  /** Format as `"n"` for integers or `"n/d"` otherwise. */
  toString(): string {
    return this.denominator === 1n ? String(this.numerator) : this.numerator + "/" + this.denominator;
  }

  /** Serialize as a string to preserve `bigint` precision. */
  toJSON(): string {
    return this.toString();
  }
}

function divisionByZero(): Result<never, MathError> {
  return Result.error(new MathError({ kind: "DivisionByZero", message: "Division by zero" }));
}

/** Reduce and fix the sign. The denominator must be nonzero. */
function build(numerator: bigint, denominator: bigint): Rational {
  const divisor = gcd(numerator, denominator) || 1n;
  const sign = denominator < 0n ? -1n : 1n;
  return new Rational({ numerator: (sign * numerator) / divisor, denominator: (sign * denominator) / divisor });
}

/**
 * Create `numerator / denominator` in lowest terms.
 *
 * @returns The reduced fraction, or `DivisionByZero` when `denominator` is `0n`.
 * @example
 * ```ts
 * Rational.make(6n, -8n).getOrThrow().toString(); // "-3/4"
 * ```
 * @category construction
 */
export function make(numerator: bigint, denominator: bigint = 1n): Result<Rational, MathError> {
  return denominator === 0n ? divisionByZero() : Result.ok(build(numerator, denominator));
}

/**
 * Convert an integer to a fraction with denominator `1n`. A `bigint` always succeeds.
 * A `number` must be a safe integer, otherwise the result is `InvalidInput`.
 * @category conversion
 */
export function fromInt(value: bigint): Rational;
export function fromInt(value: number): Result<Rational, MathError>;
export function fromInt(value: bigint | number): Rational | Result<Rational, MathError> {
  if (typeof value === "bigint") return build(value, 1n);
  return Number.isSafeInteger(value)
    ? Result.ok(build(BigInt(value), 1n))
    : Result.error(new MathError({ kind: "InvalidInput", message: "Expected a safe integer, got " + value }));
}

/**
 * Convert a decimal to an exact fraction without rounding.
 * @category conversion
 */
export function fromBigDecimal(value: BigDecimal.BigDecimal): Rational {
  return value.scale > 0
    ? build(value.coefficient, pow10(value.scale))
    : build(value.coefficient * pow10(-value.scale), 1n);
}

/**
 * Parse `"3/4"`, `"-6/8"` or a plain decimal such as `"1.25"`. Whitespace is not allowed.
 *
 * @returns The reduced fraction, `Parse` for malformed text or `DivisionByZero` for a zero denominator.
 * @example
 * ```ts
 * const amount = Rational.parse("1.25");
 * if (amount.ok) amount.value.toString(); // "5/4"
 * ```
 * @category construction
 */
export const parse: (text: string) => Result<Rational, MathError> =
  /* @__PURE__ */ Result.fn(function* parse(text: string) {
  const slash = text.indexOf("/");
  if (slash < 0) return fromBigDecimal(yield* BigDecimal.parse(text));
  const top = /^[+-]?\d+$/.test(text.slice(0, slash)) ? BigInt(text.slice(0, slash)) : undefined;
  const bottom = /^\d+$/.test(text.slice(slash + 1)) ? BigInt(text.slice(slash + 1)) : undefined;
  if (top === undefined || bottom === undefined) {
    return yield* new MathError({ kind: "Parse", message: "Invalid fraction: " + text });
  }
  return yield* make(top, bottom);
});

/**
 * Add fractions exactly. An empty input gives zero.
 * @category arithmetic
 */
export function sum(values: Iterable<Rational>): Rational {
  let total = fromInt(0n);
  for (const value of values) total = total.add(value);
  return total;
}
