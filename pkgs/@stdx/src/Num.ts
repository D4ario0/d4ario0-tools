/**
 * Parse and format numbers, check arithmetic, round values and compute statistics.
 * Malformed numbers return `ParseError`. Checked arithmetic reports `InvalidNumberError`
 * for invalid inputs such as a zero divisor. Unchecked sums and products follow JavaScript
 * number arithmetic.
 *
 * Decimal rounding and remainders use the shortest decimal spelling of each input.
 * For scaled integers, see {@link parseFixed} and {@link formatFixed}.
 *
 * @example
 * ```ts
 * import { Num } from "@d4ario0/stdx";
 *
 * Num.isBetween(3, { min: 1, max: 3 });   // true
 * Num.parseInteger("42");                 // Ok(42)
 * Num.parseInteger("4x");                 // Err(ParseError)
 * Num.floorToMultiple(125, 60).getOrThrow();  // 120
 * Num.median([3, 1, 2]);                  // Ok(2)
 * ```
 * @module
 */
import { divide as divideBigInt } from "./BigInt.ts";
import { multiple, residue, rounded, type RoundingMode } from "./_internal/num/decimal.ts";
import { guard } from "./_internal/guard.ts";
import { Result } from "./Result.ts";
import { TaggedError } from "./Data/TaggedErrors.ts";

/**
 * Recognize primitive numbers, including NaN and infinities.
 *
 * @param v - Value to test.
 * @returns Whether the input is a primitive number. Narrows the input to `number`.
 * @example
 * ```ts
 * Num.isNumber(NaN); // true
 * ```
 * @category inspection
 */
export const isNumber = (v: unknown): v is number => typeof v === "number";

/**
 * Check for a finite number without coercing strings or other values.
 *
 * @param v - Value to test.
 * @returns Whether the input is a number with a finite value.
 * @example
 * ```ts
 * Num.isFinite("42"); // false
 * ```
 * @category inspection
 */
export const isFinite = (v: unknown): boolean => Number.isFinite(v);

/**
 * True only for the numeric NaN value.
 *
 * @param v - Value to test.
 * @returns Whether the input is the numeric value `NaN`.
 * @example
 * ```ts
 * Num.isNaN(Number.NaN); // true
 * ```
 * @category inspection
 */
export const isNaN = (v: unknown): boolean => Number.isNaN(v);

/**
 * True for whole numbers, including integers outside the safe range.
 *
 * @param v - Value to test.
 * @returns Whether the input is a finite number with no fractional part.
 * @example
 * ```ts
 * Num.isInteger(3.5); // false
 * ```
 * @category inspection
 */
export const isInteger = (v: unknown): boolean => Number.isInteger(v);

/**
 * Check whether v is an integer in the inclusive range ±(2^53 − 1).
 *
 * @param v - Value to test.
 * @returns Whether the value is an integer from `Number.MIN_SAFE_INTEGER` through `Number.MAX_SAFE_INTEGER`.
 * @example
 * ```ts
 * Num.isSafeInteger(2 ** 53); // false
 * ```
 * @category inspection
 */
export const isSafeInteger = (v: unknown): boolean => Number.isSafeInteger(v);

/**
 * Strictly greater than zero, including positive infinity.
 *
 * @param v - Value to test.
 * @returns Whether the number is greater than zero. Both signed zeroes and NaN give false.
 * @example
 * ```ts
 * Num.isPositive(0); // false
 * ```
 * @category inspection
 */
export const isPositive = (v: number): boolean => v > 0;

/**
 * Strictly less than zero, including negative infinity.
 *
 * @param v - Value to test.
 * @returns Whether the number is less than zero. Both signed zeroes and NaN give false.
 * @example
 * ```ts
 * Num.isNegative(-0.5); // true
 * ```
 * @category inspection
 */
export const isNegative = (v: number): boolean => v < 0;

/**
 * Inclusive bounds. Reversed bounds and NaN never match.
 *
 * @param v - Value to test.
 * @param bounds - Inclusive lower and upper bounds.
 * @param bounds.min - Lower bound.
 * @param bounds.max - Upper bound.
 * @returns Whether `min <= v <= max`. Reversed bounds and NaN give false.
 * @example
 * ```ts
 * Num.isBetween(3, { min: 1, max: 3 }); // true
 * ```
 * @category inspection
 */
export const isBetween = (v: number, { min, max }: { min: number; max: number }): boolean =>
  v >= min && v <= max;

/**
 * An operand was outside the operation's domain, or the result overflowed.
 *
 * Inspect `parameter` and `value` to identify the rejected operand or result.
 * @category errors
 */
export class InvalidNumberError extends /* @__PURE__ */ TaggedError("Num.InvalidNumberError")<{
  /** Failed operand, derived count or computed result. */
  parameter: "v" | "step" | "numerator" | "denominator" | "sum" | "modulus" | "result"
    | "value" | "width" | "scaled" | "decimals" | "exact" | "divisor" | "total"
    | "min" | "max" | "other" | "count";
  /** Numeric value that failed validation. */
  value: number;
  message: string;
}> {}

const invalid = (parameter: InvalidNumberError["parameter"], value: number, expected: string) =>
  Result.error(new InvalidNumberError({ parameter, value, message: `Expected ${parameter} to be ${expected}` }));

// -- predicates and comparisons ----------------------------------------------

/**
 * True for safe integers divisible by two.
 *
 * @param v - Value to test.
 * @returns Whether the input is an even safe integer.
 * @example
 * ```ts
 * Num.isEven(0); // true
 * ```
 * @category inspection
 */
export const isEven = (v: number): boolean => isSafeInteger(v) && v % 2 === 0;
/**
 * True for odd safe integers of either sign.
 *
 * @param v - Value to test.
 * @returns Whether the input is an odd safe integer.
 * @example
 * ```ts
 * Num.isOdd(-3); // true
 * ```
 * @category inspection
 */
export const isOdd = (v: number): boolean => isSafeInteger(v) && v % 2 !== 0;

/**
 * Test exact decimal divisibility by a finite nonzero divisor.
 *
 * @param v - Dividend.
 * @param divisor - Candidate factor of either sign.
 * @returns True if the decimal remainder is zero. Zero divisors and non-finite inputs give false.
 * @example
 * ```ts
 * Num.isMultipleOf(0.3, 0.1); // true
 * ```
 * @category inspection
 */
export const isMultipleOf = (v: number, divisor: number): boolean =>
  isFinite(v) && isFinite(divisor) && divisor !== 0 && residue(v, divisor, false) === 0;

/**
 * Check for a positive integer power of two. Includes 1 and powers beyond the range of 32-bit bitwise operators.
 *
 * @param v - Value to test.
 * @returns Whether the number is an integer of the form `2 ** n` for a non-negative integer n.
 * @example
 * ```ts
 * Num.isPowerOfTwo(2 ** 40); // true
 * ```
 * @category inspection
 */
export const isPowerOfTwo = (v: number): boolean => {
  if (!isInteger(v) || v <= 0) return false;
  const n = BigInt(v);
  return (n & (n - 1n)) === 0n;
};

/**
 * Ascending order with signed zeroes equal and NaN last.
 *
 * @param v - Left operand.
 * @param other - Right operand.
 * @returns `-1`, `0`, or `1` for ascending order. Two NaN values compare equal.
 * @example
 * ```ts
 * Num.compare(NaN, Infinity); // 1
 * ```
 * @category comparison
 */
export const compare = (v: number, other: number): -1 | 0 | 1 => {
  if (isNaN(v)) return isNaN(other) ? 0 : 1;
  if (isNaN(other)) return -1;
  return v < other ? -1 : v > other ? 1 : 0;
};

/**
 * Constrain a finite number to an inclusive finite range.
 *
 * @param v - Finite number to constrain.
 * @param bounds - Inclusive lower and upper bounds.
 * @param bounds.min - Lower bound.
 * @param bounds.max - Upper bound.
 * @returns `Ok` with the nearest value in range, or `Err` for reversed bounds or non-finite inputs.
 * @example
 * ```ts
 * Num.clamp(12, { min: 0, max: 10 }).getOrThrow(); // 10
 * ```
 * @category comparison
 */
export const clamp = /* @__PURE__ */ Result.fn(function* clamp(
  v: number, { min, max }: { min: number; max: number },
) {
  if (!isFinite(v)) return yield* invalid("v", v, "finite");
  if (!isFinite(min)) return yield* invalid("min", min, "finite");
  if (!isFinite(max) || max < min) return yield* invalid("max", max, "finite and at least min");
  return Math.min(max, Math.max(min, v));
});

// -- parsing -----------------------------------------------------------------

/**
 * Numeric text was malformed or could not be represented in the requested format.
 *
 * The `input` field retains the original text. See {@link parse} and {@link parseInteger}.
 * @category errors
 */
export class ParseError extends /* @__PURE__ */ TaggedError("Num.ParseError")<{
  /** Original numeric text. */
  input: string;
  message: string;
}> {}

const malformed = (input: string, message: string) => Result.error(new ParseError({ input, message }));

/**
 * Parse a finite decimal, optionally signed or in scientific notation. No whitespace.
 *
 * @param v - Decimal text without surrounding whitespace.
 * @returns `Ok` with a finite JavaScript number, or {@link ParseError} for invalid syntax or overflow.
 * @example
 * ```ts
 * Num.parse("1.25e2").getOrThrow(); // 125
 * ```
 * @category parsing
 */
export const parse = /* @__PURE__ */ Result.fn(function* parse(v: string) {
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(v)) {
    const n = Number(v);
    if (isFinite(n)) return n;
  }
  return yield* malformed(v, "Expected a finite decimal number");
});

/**
 * Parse signed base-ten digits in the safe integer range.
 *
 * @param v - ASCII digits with an optional leading sign.
 * @returns `Ok` with a safe integer, or {@link ParseError} for fractions, exponents, invalid text or unsafe integers.
 * @example
 * ```ts
 * Num.parseInteger("+007").getOrThrow(); // 7
 * ```
 * @category parsing
 */
export const parseInteger = /* @__PURE__ */ Result.fn(function* parseInteger(v: string) {
  if (/^[+-]?\d+$/.test(v)) {
    const n = Number(v);
    if (isSafeInteger(n)) return n;
  }
  return yield* malformed(v, "Expected a safe decimal integer");
});

/**
 * Inverse of {@link formatFixed}. Reject excess fractional digits instead of rounding.
 *
 * @param v - Signed or unsigned decimal text with a whole part and optional fraction. No exponent.
 * @param decimals - Number of fractional digits, a non-negative safe integer.
 * @returns `Ok` with a scaled safe integer. Short fractions are padded with zeros. Invalid text, excess digits and unsafe results give {@link ParseError}. Invalid precision gives {@link InvalidNumberError}.
 * @example
 * ```ts
 * Num.parseFixed("1.2", 2).getOrThrow(); // 120
 * ```
 * @category parsing
 */
export const parseFixed = /* @__PURE__ */ Result.fn(function* parseFixed(v: string, decimals: number) {
  if (!isSafeInteger(decimals) || decimals < 0)
    return yield* invalid("decimals", decimals, "a non-negative safe integer");
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(v);
  if (!match) return yield* malformed(v, "Expected a decimal with a whole-number part");
  const [, sign, whole, fraction = ""] = match;
  if (fraction.length > decimals) return yield* malformed(v, "Too many fractional digits");
  const digits = (whole! + fraction).replace(/^0+/, "");
  if (!digits) return 0;
  const padding = decimals - fraction.length;
  if (digits.length + padding <= 16) {
    const n = Number(sign + digits + "0".repeat(padding));
    if (isSafeInteger(n)) return n;
  }
  return yield* malformed(v, "Scaled value exceeds the safe integer range");
});

/**
 * Insert a decimal point into a scaled safe integer, preserving trailing zeros exactly.
 *
 * @param scaled - Safe integer in units of `10 ** -decimals`.
 * @param decimals - Number of fractional digits, a non-negative safe integer.
 * @returns `Ok` with fixed-point text suitable for {@link parseFixed}. Invalid inputs or an impossible string length return an error.
 * @example
 * ```ts
 * Num.formatFixed(-5, 2).getOrThrow(); // "-0.05"
 * ```
 * @category formatting
 */
export const formatFixed = /* @__PURE__ */ Result.fn(function* formatFixed(scaled: number, decimals: number) {
  if (!isSafeInteger(scaled)) return yield* invalid("scaled", scaled, "a safe integer");
  if (!isSafeInteger(decimals) || decimals < 0)
    return yield* invalid("decimals", decimals, "a non-negative safe integer");
  if (decimals === 0) return String(scaled);
  // The sign and decimal point can exceed the string limit even if padding succeeds.
  const formatted = Result.try(() => {
    const digits = String(Math.abs(scaled)).padStart(decimals + 1, "0");
    const sign = scaled < 0 ? "-" : "";
    return sign + digits.slice(0, -decimals) + "." + digits.slice(-decimals);
  });
  if (formatted.ok) return formatted.value;
  return yield* invalid("decimals", decimals, "within the runtime string length limit");
});

// -- arithmetic --------------------------------------------------------------

const finiteResult = (n: number): Result<number, InvalidNumberError> =>
  isFinite(n) ? Result.ok(n) : invalid("result", n, "finite");

/**
 * Divide finite operands, rejecting zero denominators and overflow.
 *
 * @param numerator - Finite dividend.
 * @param denominator - Finite nonzero divisor.
 * @returns `Ok` with the quotient, or `Err` for invalid operands or overflow.
 * @example
 * ```ts
 * Num.divide(3, 2).getOrThrow(); // 1.5
 * ```
 * @category arithmetic
 */
export const divide = /* @__PURE__ */ Result.fn(function* divide(numerator: number, denominator: number) {
  if (!isFinite(numerator)) return yield* invalid("numerator", numerator, "finite");
  if (!isFinite(denominator) || denominator === 0)
    return yield* invalid("denominator", denominator, "finite and nonzero");
  return yield* finiteResult(numerator / denominator);
});

/**
 * Decimal remainder with the dividend's sign, including negative zero.
 *
 * @param v - Finite dividend.
 * @param divisor - Finite nonzero divisor of either sign.
 * @returns `Ok` with the signed remainder, or `Err` for invalid operands. See {@link modulo} for a non-negative result.
 * @example
 * ```ts
 * Num.remainder(-7, 3).getOrThrow(); // -1
 * ```
 * @category arithmetic
 */
export const remainder = /* @__PURE__ */ Result.fn(function* remainder(v: number, divisor: number) {
  if (!isFinite(v)) return yield* invalid("v", v, "finite");
  if (!isFinite(divisor) || divisor === 0) return yield* invalid("divisor", divisor, "finite and nonzero");
  return residue(v, divisor, false);
});

/**
 * Non-negative decimal residue for a positive modulus.
 *
 * @param v - Finite dividend.
 * @param modulus - Positive finite modulus.
 * @returns `Ok` with a value in `[0, modulus)`, or `Err` for invalid operands or a residue that rounds to the modulus.
 * @example
 * ```ts
 * Num.modulo(-7, 3).getOrThrow(); // 2
 * ```
 * @category arithmetic
 */
export const modulo = /* @__PURE__ */ Result.fn(function* modulo(v: number, modulus: number) {
  if (!isFinite(v)) return yield* invalid("v", v, "finite");
  if (!isFinite(modulus) || modulus <= 0) return yield* invalid("modulus", modulus, "finite and positive");
  const r = residue(v, modulus, true);
  if (r < modulus) return r;
  return yield* invalid("result", r, "representable below the modulus");
});

/**
 * Smallest power of two at least as large as the positive safe integer v.
 *
 * @param v - Positive safe integer.
 * @returns `Ok` with the next power, including v itself if already a power of two. The result may reach `2 ** 53`. Invalid input gives `Err`.
 * @example
 * ```ts
 * Num.nextPow2(17).getOrThrow(); // 32
 * ```
 * @category arithmetic
 */
export const nextPow2 = /* @__PURE__ */ Result.fn(function* nextPow2(v: number) {
  if (!isSafeInteger(v) || v <= 0) return yield* invalid("v", v, "a positive safe integer");
  let power = 1;
  while (power < v) power *= 2;
  return power;
});

/**
 * Non-negative greatest common divisor of safe integers. gcd(0, 0) is zero.
 *
 * @param v - First safe integer.
 * @param other - Second safe integer.
 * @returns `Ok` with the greatest common divisor of the absolute values, or `Err` for unsafe or fractional inputs.
 * @example
 * ```ts
 * Num.gcd(-54, 24).getOrThrow(); // 6
 * ```
 * @category arithmetic
 */
export const gcd = /* @__PURE__ */ Result.fn(function* gcd(v: number, other: number) {
  if (!isSafeInteger(v)) return yield* invalid("v", v, "a safe integer");
  if (!isSafeInteger(other)) return yield* invalid("other", other, "a safe integer");
  let a = Math.abs(v);
  let b = Math.abs(other);
  while (b !== 0) [a, b] = [b, a % b];
  return a;
});

/**
 * Least common multiple of safe integers. Fails when the result is unsafe.
 *
 * @param v - First safe integer.
 * @param other - Second safe integer.
 * @returns `Ok` with the non-negative least common multiple, zero if either input is zero. Unsafe inputs or results give `Err`.
 * @example
 * ```ts
 * Num.lcm(6, 8).getOrThrow(); // 24
 * ```
 * @category arithmetic
 */
export const lcm = (v: number, other: number): Result<number, InvalidNumberError> =>
  gcd(v, other).map(d => {
    if (v === 0 || other === 0) return Result.ok(0);
    const n = Math.abs((v / d) * other);
    return isSafeInteger(n) ? Result.ok(n) : invalid("result", n, "a safe integer");
  });

// -- rounding ----------------------------------------------------------------

/**
 * Round to non-negative decimal places. Exact ties go toward positive infinity.
 *
 * @param v - Finite number to round.
 * @param decimals - Number of fractional digits, a non-negative safe integer. Defaults to zero.
 * @returns `Ok` with the rounded number, or `Err` for invalid inputs.
 * @example
 * ```ts
 * Num.round(1.005, 2).getOrThrow(); // 1.01
 * ```
 * @category rounding
 */
export const round = /* @__PURE__ */ Result.fn(function* round(v: number, decimals: number = 0) {
  if (!isFinite(v)) return yield* invalid("v", v, "finite");
  if (!isSafeInteger(decimals) || decimals < 0)
    return yield* invalid("decimals", decimals, "a non-negative safe integer");
  return yield* finiteResult(rounded(v, decimals));
});

const toMultiple = /* @__PURE__ */ Result.fn(function* toMultiple(v: number, step: number, mode: RoundingMode) {
  if (!isFinite(v)) return yield* invalid("v", v, "finite");
  if (!isFinite(step) || step <= 0) return yield* invalid("step", step, "positive and finite");
  return yield* finiteResult(multiple(v, step, mode));
});

/**
 * Round down to a multiple of a positive decimal step.
 *
 * @param v - Finite number to round.
 * @param step - Positive finite spacing between multiples.
 * @returns `Ok` with the greatest multiple at or below v, or `Err` for invalid inputs or overflow.
 * @example
 * ```ts
 * Num.floorToMultiple(-11, 5).getOrThrow(); // -15
 * ```
 * @category rounding
 */
export const floorToMultiple = (v: number, step: number) => toMultiple(v, step, "floor");
/**
 * Round up to a multiple of a positive decimal step.
 *
 * @param v - Finite number to round.
 * @param step - Positive finite spacing between multiples.
 * @returns `Ok` with the least multiple at or above v, or `Err` for invalid inputs or overflow.
 * @example
 * ```ts
 * Num.ceilToMultiple(-11, 5).getOrThrow(); // -10
 * ```
 * @category rounding
 */
export const ceilToMultiple = (v: number, step: number) => toMultiple(v, step, "ceil");
/**
 * Nearest multiple of a positive decimal step, with ties toward positive infinity.
 *
 * @param v - Finite number to round.
 * @param step - Positive finite spacing between multiples.
 * @returns `Ok` with the nearest multiple, or `Err` for invalid inputs or overflow.
 * @example
 * ```ts
 * Num.roundToMultiple(-15, 10).getOrThrow(); // -10
 * ```
 * @category rounding
 */
export const roundToMultiple = (v: number, step: number) => toMultiple(v, step, "halfCeil");

/**
 * Divide non-negative safe integers, rounding to nearest with ties upward.
 * The denominator must be positive. Comparing the remainder avoids rounding
 * the quotient to a half before deciding which way to round.
 *
 * @param numerator - Non-negative safe integer.
 * @param denominator - Positive safe integer.
 * @returns `Ok` with the nearest integer quotient, or `Err` for invalid inputs.
 * @example
 * ```ts
 * Num.divideRoundHalfCeil(5, 2).getOrThrow(); // 3
 * ```
 * @category rounding
 */
export const divideRoundHalfCeil = /* @__PURE__ */ Result.fn(function* divideRoundHalfCeil(
  numerator: number, denominator: number,
) {
  if (!isSafeInteger(numerator) || numerator < 0)
    return yield* invalid("numerator", numerator, "a non-negative safe integer");
  if (!isSafeInteger(denominator) || denominator <= 0)
    return yield* invalid("denominator", denominator, "a positive safe integer");
  return Number(divideBigInt(BigInt(numerator), BigInt(denominator), "halfCeil"));
});

// -- aggregation -------------------------------------------------------------

/**
 * Add numbers in iteration order using JavaScript arithmetic.
 *
 * @param values - Numbers to consume once.
 * @returns The sum, starting at zero. Use {@link sumChecked} to reject NaN and infinities.
 * @example
 * ```ts
 * Num.sum([1, 2, 3]); // 6
 * ```
 * @category aggregation
 */
export const sum = (values: Iterable<number>): number =>
  Iterator.from(values).reduce((total, value) => total + value, 0);

/**
 * Sum a numeric projection in one pass.
 *
 * @param items - Items to consume once.
 * @param valueOf - Extracts a number from each item.
 * @returns The sum, starting at zero. Use {@link sumByChecked} to reject non-finite values.
 * @throws A `Panic` if the projection throws.
 * @example
 * ```ts
 * Num.sumBy([{ n: 2 }, { n: 3 }], item => item.n); // 5
 * ```
 * @category aggregation
 */
export const sumBy = <T>(items: Iterable<T>, valueOf: (item: T) => number): number =>
  sum(Iterator.from(items).map(item => guard("Num.sumBy", () => valueOf(item))));

/**
 * Multiply numbers in iteration order using JavaScript arithmetic.
 *
 * @param values - Numbers to consume once.
 * @returns The product, starting at one. Use {@link productChecked} to reject NaN and infinities.
 * @example
 * ```ts
 * Num.product([2, 3, 4]); // 24
 * ```
 * @category aggregation
 */
export const product = (values: Iterable<number>): number =>
  Iterator.from(values).reduce((total, value) => total * value, 1);

/**
 * Add finite numbers in iteration order using JavaScript addition. Empty input gives zero.
 *
 * @param values - Iterable of finite numbers, consumed once.
 * @returns `Ok` with the sum, zero for empty input. Non-finite inputs or results give `Err`.
 * @example
 * ```ts
 * Num.sumChecked([1, 2, 3]).getOrThrow(); // 6
 * ```
 * @category aggregation
 */
export const sumChecked = /* @__PURE__ */ Result.fn(function* sumChecked(values: Iterable<number>) {
  let total = 0;
  for (const value of values) {
    if (!isFinite(value)) return yield* invalid("value", value, "finite");
    total += value;
    if (!isFinite(total)) return yield* invalid("result", total, "finite");
  }
  return total;
});

/**
 * Sum one numeric projection per item, stopping at the first invalid value.
 *
 * @param items - Input iterable, consumed once.
 * @param valueOf - Extracts a finite number from each item.
 * @returns `Ok` with the sum, zero for empty input. Non-finite values or intermediate totals give `Err`.
 * @throws A `Panic` if `valueOf` throws.
 * @example
 * ```ts
 * Num.sumByChecked([{ n: 2 }, { n: 3 }], item => item.n).getOrThrow(); // 5
 * ```
 * @category aggregation
 */
export const sumByChecked = <T>(
  items: Iterable<T>, valueOf: (item: T) => number,
): Result<number, InvalidNumberError> =>
  sumChecked(Iterator.from(items).map(item => guard("Num.sumByChecked", () => valueOf(item))));

/**
 * Multiply finite numbers in iteration order. Empty input gives one.
 *
 * @param values - Iterable of finite numbers, consumed once.
 * @returns `Ok` with the product, one for empty input. Non-finite inputs or results give `Err`.
 * @example
 * ```ts
 * Num.productChecked([2, 3, 4]).getOrThrow(); // 24
 * ```
 * @category aggregation
 */
export const productChecked = /* @__PURE__ */ Result.fn(function* productChecked(values: Iterable<number>) {
  let total = 1;
  for (const value of values) {
    if (!isFinite(value)) return yield* invalid("value", value, "finite");
    total *= value;
    if (!isFinite(total)) return yield* invalid("result", total, "finite");
  }
  return total;
});

/**
 * Arithmetic mean of a non-empty iterable, computed in one pass.
 *
 * @param values - Iterable of finite numbers, consumed once.
 * @returns `Ok` with the arithmetic mean. Non-finite inputs or results give `Err`. Empty input also gives `Err`.
 * @example
 * ```ts
 * Num.average([2, 3, 7]).getOrThrow(); // 4
 * ```
 * @category aggregation
 */
export const average = /* @__PURE__ */ Result.fn(function* average(values: Iterable<number>) {
  let count = 0;
  let mean = 0;
  for (const value of values) {
    if (!isFinite(value)) return yield* invalid("value", value, "finite");
    count++;
    const delta = value - mean;
    // Opposite-sign extremes can overflow before division.
    mean += isFinite(delta) ? delta / count : value / count - mean / count;
  }
  if (count) return yield* finiteResult(mean);
  return yield* invalid("count", count, "positive");
});

// -- formatting --------------------------------------------------------------

/**
 * Pad a safe integer to at least width digits. The sign does not count toward width.
 *
 * @param v - Safe integer of either sign.
 * @param width - Minimum digit count, a non-negative safe integer.
 * @returns `Ok` with the padded text. Invalid inputs or an impossible string length give `Err`.
 * @example
 * ```ts
 * Num.zeroPad(-7, 3).getOrThrow(); // "-007"
 * ```
 * @category formatting
 */
export const zeroPad = /* @__PURE__ */ Result.fn(function* zeroPad(v: number, width: number) {
  if (!isSafeInteger(v)) return yield* invalid("v", v, "a safe integer");
  if (!isSafeInteger(width) || width < 0) return yield* invalid("width", width, "a non-negative safe integer");
  try {
    return (v < 0 ? "-" : "") + String(Math.abs(v)).padStart(width, "0");
  } catch (error) {
    if (error instanceof RangeError) return yield* invalid("width", width, "within the runtime string length limit");
    throw error;
  }
});


/**
 * Arithmetic mean of a number projected from each item.
 *
 * @param v - Any iterable of items.
 * @param valueOf - Picks the number to average. It must return a finite number.
 * @returns `Ok` with the mean, or `Err` for an empty input or a non-finite value (the same errors as {@link average}).
 * @example
 * ```ts
 * Num.averageBy([{ score: 2 }, { score: 5 }], row => row.score); // Ok(3.5)
 * Num.averageBy([], (row: { score: number }) => row.score);     // Err(InvalidNumberError)
 * ```
 * @category aggregation
 */
export function averageBy<T>(v: Iterable<T>, valueOf: (item: T) => number): Result<number, InvalidNumberError> {
  return average(Iterator.from(v).map(item => guard("Num.averageBy", () => valueOf(item))));
}

/**
 * Median of a non-empty iterable of finite numbers. With an even count it is the mean of the two
 * middle values. The input is not changed.
 *
 * @param v - The numbers.
 * @returns `Ok` with the median, or `Err` for an empty input or a non-finite value.
 * @example
 * ```ts
 * Num.median([3, 1, 2]);    // Ok(2)
 * Num.median([1, 2, 3, 4]); // Ok(2.5)
 * Num.median([]);           // Err(InvalidNumberError)
 * ```
 * @category aggregation
 */
export const median = /* @__PURE__ */ Result.fn(function* median(v: Iterable<number>) {
  const values: number[] = [];
  for (const x of v) {
    if (!isFinite(x)) return yield* invalid("value", x, "finite");
    values.push(x);
  }
  if (!values.length) return yield* invalid("count", 0, "positive");
  values.sort(compare);
  const mid = Math.floor(values.length / 2);
  if (values.length % 2) return values[mid]!;
  const a = values[mid - 1]!, b = values[mid]!;
  // Halve separately only on overflow, preserving subnormal pairs.
  return isFinite(a + b) ? (a + b) / 2 : a / 2 + b / 2;
});
