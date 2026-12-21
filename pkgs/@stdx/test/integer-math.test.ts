import { assertError, unwrapError } from "@d4ario0/stdx/Testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { Num } from "@d4ario0/stdx";
import { IntegerMath as M, MathError } from "@d4ario0/stdx";

const max = Number.MAX_SAFE_INTEGER;

test("combinatorics preserves exact safe counts and stops on overflow", () => {
  assert.equal(M.factorial(0).getOrThrow(), 1);
  assert.equal(M.factorial(18).getOrThrow(), 6402373705728000);
  assertError(M.factorial(19));
  assertError(M.factorial(max));
  assert.equal(M.binomial(0, 0).getOrThrow(), 1);
  assert.equal(M.binomial(52, 5).getOrThrow(), 2598960);
  assert.equal(M.binomial(56, 28).getOrThrow(), 7648690600760440);
  assert.equal(M.binomial(max, max - 1).getOrThrow(), max);
  assertError(M.binomial(57, 28));
  assertError(M.binomial(max, 2 ** 51));
  assertError(M.binomial(3, 4));
  assertError(M.binomial(3, -1));
  assertError(M.factorial(-1));
});

test("Bézout identity and modular inverses hold with signs and safe integer extremes", () => {
  for (const a of [-max, -240, -13, -1, 0, 1, 37, max - 1, max]) {
    for (const b of [-max, -46, 0, 1, 2, 11, 46, max - 2, max]) {
      const { gcd, x, y } = M.extendedGcd(a, b).getOrThrow();
      assert.equal(gcd, Num.gcd(a, b).getOrThrow());
      assert.equal(BigInt(a) * BigInt(x) + BigInt(b) * BigInt(y), BigInt(gcd));
      const inverse = M.modInverse(a, b);
      if (b <= 1 || gcd !== 1) assertError(inverse);
      else {
        const i = inverse.getOrThrow();
        assert.ok(i >= 0 && i < b);
        assert.equal((BigInt(a) * BigInt(i) - 1n) % BigInt(b), 0n);
      }
    }
  }
});

test("modular powers avoid unsafe products and handle exponent zero", () => {
  assert.equal(M.modPow(0, 0, 1).getOrThrow(), 0);
  assert.equal(M.modPow(0, 0, 7).getOrThrow(), 1);
  assert.equal(M.modPow(-2, 5, 7).getOrThrow(), 3);
  assert.equal(M.modPow(max - 1, max, max).getOrThrow(), max - 1);
  assert.equal(M.modPow(max - 123, 37, max).getOrThrow(), Number(BigInt(max - 123) ** 37n % BigInt(max)));
  assertError(M.modPow(2, -1, 3));
  assertError(M.modPow(2, 3, 0));
});

test("primality agrees with trial division and rejects strong pseudoprimes", () => {
  for (let n = 0; n <= 5000; n++) {
    let prime = n >= 2;
    for (let i = 2; i * i <= n && prime; i++) prime = n % i !== 0;
    assert.equal(M.isPrime(n), prime, String(n));
  }
  assert.ok(M.isPrime(2 ** 31 - 1));
  assert.ok(!M.isPrime(341550071728321));
  assert.ok(!M.isPrime(max));
});

test("factors are ordered, preserve multiplicity and reconstruct the input", () => {
  assert.deepEqual(M.primeFactors(1).getOrThrow(), []);
  assert.deepEqual(M.primeFactors(84).getOrThrow(), [2, 2, 3, 7]);
  assert.deepEqual(M.primeFactors(max).getOrThrow(), [6361, 69431, 20394401]);
  for (let n = 2; n <= 2000; n++) {
    const factors = M.primeFactors(n).getOrThrow();
    assert.ok(factors.every((p, i) => M.isPrime(p) && (!i || p >= (factors[i - 1])!)));
    assert.equal(factors.reduce((a, b) => a * b, 1), n);
  }
  assertError(M.primeFactors(0));
  assertError(M.primeFactors(-5));
});

test("invalid operands produce typed errors or false", () => {
  for (const v of [1.5, NaN, Infinity, max + 1]) {
    assert.equal(M.isPrime(v), false);
    for (const result of [
      M.factorial(v), M.binomial(v, 1), M.binomial(4, v), M.primeFactors(v),
      M.extendedGcd(v, 1), M.extendedGcd(1, v), M.modInverse(v, 3), M.modInverse(1, v),
      M.modPow(v, 1, 3), M.modPow(2, v, 3), M.modPow(2, 1, v),
    ]) assert.ok(unwrapError(result) instanceof MathError);
  }
});

test("modulo complement handles negative sums and exact multiples", () => {
  for (const sum of [-max, -27, -20, -1, 0, 1, 20, 27, max]) {
    for (const modulus of [1, 10, max]) {
      const complement = M.moduloComplement(sum, modulus).getOrThrow();
      assert.ok(complement >= 0 && complement < modulus);
      assert.equal((BigInt(sum) + BigInt(complement)) % BigInt(modulus), 0n);
    }
  }
  assert.equal(M.moduloComplement(27, 10).getOrThrow(), 3);
  assert.equal(M.moduloComplement(-20, 10).getOrThrow(), 0);
  for (const v of [0.1, max + 1, Infinity, NaN]) {
    const r = M.moduloComplement(v, 1);
    assert.match(unwrapError(r).message, /sum/);
  }
  for (const v of [0, -1, 0.1, max + 1, Infinity, NaN]) {
    const r = M.moduloComplement(2, v);
    assert.match(unwrapError(r).message, /modulus/);
  }
});
