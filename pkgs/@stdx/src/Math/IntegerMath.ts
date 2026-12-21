/**
 * Count combinations, factor integers, compute modular powers and divide whole units fairly.
 *
 * Use safe integers from `-Number.MAX_SAFE_INTEGER` through `Number.MAX_SAFE_INTEGER`.
 * Except for `isPrime`, each function returns a `Result`. Invalid arguments and
 * results outside the safe range return `MathError` with kind `InvalidInput`.
 *
 * @example
 * ```ts
 * import { IntegerMath } from "@d4ario0/stdx";
 *
 * // How many ways can we choose a team of three?
 * function teamCount(players: number) {
 *   const count = IntegerMath.binomial(players, 3);
 *   if (!count.ok) return count.error.message;
 *   return String(count.value);
 * }
 *
 * teamCount(12); // "220"
 * ```
 *
 * @module
 */
import { Result } from "../Result.ts";
import { isSafeInteger } from "../Num.ts";
import { MathError } from "./MathError.ts";

const invalid = (parameter: string, value: number, expected: string) =>
  Result.error(new MathError({
    kind: "InvalidInput",
    message: `Expected ${parameter} to be ${expected}, got ${String(value)}`,
  }));

/**
 * Split a total into whole units. Each share starts at the floor of `exact[i] / divisor`.
 * Give the remaining units to the largest fractional parts, breaking ties by input order.
 *
 * For proportional weights, multiply each weight by the total to get its numerator.
 * Use the sum of the weights as the divisor. Each product must be a safe integer.
 *
 * @param exact - Non-negative numerators in recipient order.
 * @param divisor - Positive denominator shared by all recipients.
 * @param total - Non-negative number of whole units to distribute.
 * @returns Shares in input order that sum to `total`. Returns `InvalidInput` if the total is below the sum of the floors or above the sum of the ceilings.
 * @example
 * ```ts
 * // Split 7 seats in the ratio 5:3:2.
 * IntegerMath.largestRemainderShares([35, 21, 14], 10, 7).getOrThrow(); // [4, 2, 1]
 * // Split 100 cents equally. The first recipient wins the tie.
 * IntegerMath.largestRemainderShares([100, 100, 100], 3, 100).getOrThrow(); // [34, 33, 33]
 * IntegerMath.largestRemainderShares([10, 10], 10, 3).ok; // false
 * ```
 * @category allocation
 */
export const largestRemainderShares: (exact: readonly number[], divisor: number, total: number) => Result<number[], MathError> =
  /* @__PURE__ */ Result.fn(function* largestRemainderShares(exact: readonly number[], divisor: number, total: number) {
  if (!isSafeInteger(divisor) || divisor <= 0) return yield* invalid("divisor", divisor, "a positive safe integer");
  if (!isSafeInteger(total) || total < 0) return yield* invalid("total", total, "a non-negative safe integer");

  const shares: number[] = [];
  const candidates: { index: number; remainder: number }[] = [];
  // Deduct instead of accumulating potentially unsafe sums of numerators.
  let left = total;
  for (const [index, value] of exact.entries()) {
    if (!isSafeInteger(value) || value < 0)
      return yield* invalid("exact", value, `a non-negative safe integer at index ${index}`);
    const remainder = value % divisor;
    const share = (value - remainder) / divisor;
    if (share > left) return yield* invalid("total", total, "at least the sum of the floors");
    left -= share;
    shares.push(share);
    if (remainder > 0) candidates.push({ index, remainder });
  }
  if (left > candidates.length) return yield* invalid("total", total, "at most the sum of the ceilings");
  if (left > 0) {
    candidates.sort((a, b) => b.remainder - a.remainder || a.index - b.index);
    for (let i = 0; i < left; i++) shares[candidates[i]!.index]!++;
  }
  return shares;
});

/**
 * Count the ways to arrange all `n` distinct items in order. For unordered subsets use [binomial](#binomial).
 *
 * @returns The factorial, or `InvalidInput` unless `n` is an integer from 0 to 18. `19!` exceeds the safe integer range.
 * @example
 * ```ts
 * IntegerMath.factorial(0).getOrThrow(); // 1
 * IntegerMath.factorial(5).getOrThrow(); // 120
 * IntegerMath.factorial(19).ok; // false
 * ```
 * @category combinatorics
 */
export const factorial: (n: number) => Result<number, MathError> =
  /* @__PURE__ */ Result.fn(function* factorial(n: number) {
  if (!isSafeInteger(n) || n < 0) return yield* invalid("v", n, "a non-negative safe integer");
  let product = 1;
  for (let i = 2; i <= n; i++) {
    product *= i;
    if (!isSafeInteger(product)) return yield* invalid("result", product, "a safe integer");
  }
  return product;
});

/**
 * Count the ways to choose `k` distinct items from `n` without replacement. Order does not matter.
 * The calculation avoids factorials, so the count can fit even when `n!` is too large.
 *
 * @param n - Number of available items, at least zero.
 * @param k - Number of items to choose, from zero through `n`.
 * @returns The exact count, or `InvalidInput` for an invalid selection size or an unsafe count.
 * @example
 * ```ts
 * IntegerMath.binomial(52, 5).getOrThrow(); // 2598960 five-card hands
 * IntegerMath.binomial(52, 0).getOrThrow(); // 1 empty hand
 * IntegerMath.binomial(3, 4).ok; // false
 * ```
 * @category combinatorics
 */
export const binomial: (n: number, k: number) => Result<number, MathError> =
  /* @__PURE__ */ Result.fn(function* binomial(n: number, k: number) {
  if (!isSafeInteger(n) || n < 0) return yield* invalid("v", n, "a non-negative safe integer");
  if (!isSafeInteger(k) || k < 0 || k > n) return yield* invalid("count", k, "an integer between 0 and n");
  // Up to the midpoint the coefficients only grow, so overflow can stop the loop early.
  const limit = Math.min(k, n - k);
  let count = 1n;
  for (let i = 1; i <= limit; i++) {
    count = count * BigInt(n - i + 1) / BigInt(i);
    if (count > Number.MAX_SAFE_INTEGER) return yield* invalid("result", Number(count), "a safe integer");
  }
  return Number(count);
});

/**
 * Find Bézout coefficients that express the greatest common divisor as a linear combination.
 * Use `Num.gcd` from `@d4ario0/stdx` if you only need the divisor.
 *
 * @param v - Integer multiplied by `x`.
 * @param other - Integer multiplied by `y`. Either argument can be negative or zero.
 * @returns A non-negative `gcd` and coefficients satisfying `v * x + other * y === gcd` in exact arithmetic. Two zeros give a gcd of zero.
 * @example
 * ```ts
 * const { gcd, x, y } = IntegerMath.extendedGcd(240, 46).getOrThrow();
 * 240 * x + 46 * y === gcd; // true, because 240 × (−9) + 46 × 47 = 2
 * ```
 * @category number theory
 */
export const extendedGcd: (v: number, other: number) => Result<{ gcd: number; x: number; y: number }, MathError> =
  /* @__PURE__ */ Result.fn(function* extendedGcd(v: number, other: number) {
  if (!isSafeInteger(v)) return yield* invalid("v", v, "a safe integer");
  if (!isSafeInteger(other)) return yield* invalid("other", other, "a safe integer");
  let a = BigInt(v), b = BigInt(other);
  let x = 1n, y = 0n, nextX = 0n, nextY = 1n;
  while (b !== 0n) {
    const q = a / b;
    [a, b] = [b, a % b];
    [x, nextX] = [nextX, x - q * nextX];
    [y, nextY] = [nextY, y - q * nextY];
  }
  const sign = a < 0n ? -1n : 1n;
  return { gcd: Number(sign * a), x: Number(sign * x), y: Number(sign * y) };
});

/**
 * Find the number that undoes multiplication by `v` modulo `modulus`.
 * An inverse exists exactly when the two inputs have a greatest common divisor of one.
 *
 * @param v - Integer to invert, which may be negative.
 * @param modulus - Integer greater than one.
 * @returns The unique inverse from zero through `modulus - 1`, or `InvalidInput` if the inputs are invalid or no inverse exists.
 * @example
 * ```ts
 * IntegerMath.modInverse(3, 11).getOrThrow(); // 4, since 3 × 4 leaves remainder 1
 * IntegerMath.modInverse(6, 9).ok; // false, both are divisible by 3
 * ```
 * @category modular arithmetic
 */
export const modInverse: (v: number, modulus: number) => Result<number, MathError> =
  /* @__PURE__ */ Result.fn(function* modInverse(v: number, modulus: number) {
  if (!isSafeInteger(modulus) || modulus <= 1) return yield* invalid("modulus", modulus, "a safe integer above one");
  const result = extendedGcd(v, modulus);
  const { gcd, x } = yield* result;
  if (gcd !== 1) return yield* invalid("v", v, "coprime to the modulus");
  return x < 0 ? x + modulus : x;
});

/**
 * Smallest non-negative integer to add to `sum` to reach a multiple of `modulus`.
 * Useful for check digits, where the digit completes a weighted sum.
 *
 * @param sum - Safe integer of either sign.
 * @param modulus - Positive safe integer.
 * @returns `Ok` with the amount to add, zero for an exact multiple. Invalid inputs give `InvalidInput`.
 * @example
 * ```ts
 * IntegerMath.moduloComplement(27, 10).getOrThrow(); // 3
 * IntegerMath.moduloComplement(-27, 10).getOrThrow(); // 7
 * IntegerMath.moduloComplement(30, 10).getOrThrow(); // 0
 * ```
 * @category modular arithmetic
 */
export const moduloComplement: (sum: number, modulus: number) => Result<number, MathError> =
  /* @__PURE__ */ Result.fn(function* moduloComplement(sum: number, modulus: number) {
  if (!isSafeInteger(sum)) return yield* invalid("sum", sum, "a safe integer");
  if (!isSafeInteger(modulus) || modulus <= 0)
    return yield* invalid("modulus", modulus, "a positive safe integer");
  const remainder = sum % modulus;
  if (remainder === 0) return 0;
  return remainder < 0 ? -remainder : modulus - remainder;
});

const power = (base: bigint, exponent: bigint, modulus: bigint) => {
  let result = 1n % modulus;
  base %= modulus;
  if (base < 0n) base += modulus;
  while (exponent > 0n) {
    if (exponent & 1n) result = result * base % modulus;
    base = base * base % modulus;
    exponent >>= 1n;
  }
  return result;
};

/**
 * Compute the remainder of a power without constructing the full power. Intermediate
 * products use exact integer arithmetic even when the power exceeds the safe range.
 *
 * @param base - Integer to raise to a power, which may be negative.
 * @param exponent - Non-negative integer. An exponent of zero gives one before reduction.
 * @param modulus - Positive integer.
 * @returns The residue from zero through `modulus - 1`. A modulus of one always gives zero.
 * @example
 * ```ts
 * IntegerMath.modPow(-2, 5, 7).getOrThrow(); // 3, since −32 = −5 × 7 + 3
 * IntegerMath.modPow(2, 1000, 10).getOrThrow(); // 6, the last decimal digit
 * ```
 * @category modular arithmetic
 */
export const modPow: (base: number, exponent: number, modulus: number) => Result<number, MathError> =
  /* @__PURE__ */ Result.fn(function* modPow(base: number, exponent: number, modulus: number) {
  if (!isSafeInteger(base)) return yield* invalid("v", base, "a safe integer");
  if (!isSafeInteger(exponent) || exponent < 0) return yield* invalid("other", exponent, "a non-negative safe integer");
  if (!isSafeInteger(modulus) || modulus <= 0) return yield* invalid("modulus", modulus, "a positive safe integer");
  return Number(power(BigInt(base), BigInt(exponent), BigInt(modulus)));
});

const smallPrimes = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37];

/**
 * Test whether an integer has exactly two positive divisors. Use [primeFactors](#primefactors) to find the divisors that are prime.
 *
 * @returns A plain boolean. Values below two, fractions and unsafe integers return `false`.
 * @example
 * ```ts
 * IntegerMath.isPrime(97); // true
 * IntegerMath.isPrime(1); // false
 * IntegerMath.isPrime(49); // false
 * ```
 * @category number theory
 */
export const isPrime = (v: number): boolean => {
  if (!isSafeInteger(v) || v < 2) return false;
  for (const p of smallPrimes) {
    if (v % p === 0) return v === p;
  }
  if (v < 41 * 41) return true;

  // Miller–Rabin with the first twelve prime bases is deterministic throughout the safe integer range.
  const n = BigInt(v);
  let d = n - 1n;
  let s = 0;
  while (d % 2n === 0n) {
    d /= 2n;
    s++;
  }
  return smallPrimes.every(base => {
    let x = power(BigInt(base), d, n);
    if (x === 1n || x === n - 1n) return true;
    for (let i = 1; i < s; i++) {
      x = x * x % n;
      if (x === n - 1n) return true;
    }
    return false;
  });
};

/**
 * Write a positive safe integer as a product of primes. For a yes-or-no primality check,
 * [isPrime](#isprime) avoids trial division, which can take O(√v) steps for two large prime factors.
 *
 * @returns Prime factors in ascending order, including repeats. One gives an empty array. Zero and negative integers give `InvalidInput`.
 * @example
 * ```ts
 * IntegerMath.primeFactors(84).getOrThrow(); // [2, 2, 3, 7]
 * IntegerMath.primeFactors(97).getOrThrow(); // [97]
 * IntegerMath.primeFactors(1).getOrThrow(); // []
 * ```
 * @category number theory
 */
export const primeFactors: (v: number) => Result<number[], MathError> =
  /* @__PURE__ */ Result.fn(function* primeFactors(v: number) {
  if (!isSafeInteger(v) || v < 1) return yield* invalid("v", v, "a positive safe integer");
  const factors: number[] = [];
  const extract = (p: number) => {
    while (v % p === 0) {
      factors.push(p);
      v /= p;
    }
  };
  extract(2);
  extract(3);
  // Every remaining prime is one less or one more than a multiple of six.
  if (!isPrime(v)) {
    for (let p = 5; p * p <= v; p += 6) {
      extract(p);
      extract(p + 2);
    }
  }
  if (v > 1) factors.push(v);
  return factors;
});
