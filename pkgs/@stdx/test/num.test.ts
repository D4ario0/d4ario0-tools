import { assertError, unwrapError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { Num, isPanic, type Result } from "@d4ario0/stdx";
import * as direct from "@d4ario0/stdx/num";

const max = Number.MAX_SAFE_INTEGER;

const invalid = <T>(r: Result<T, Num.InvalidNumberError>, parameter: string) => {
  assertError(r);
  assert.ok(r.error instanceof Num.InvalidNumberError);
  assert.equal(r.error._tag, "Num.InvalidNumberError");
  assert.equal(r.error.parameter, parameter);
};

test("number predicates do not coerce values", () => {
  assert.equal(Num.isNumber, direct.isNumber);
  for (const v of ["1", null, undefined, true, 1n]) {
    assert.ok(!Num.isNumber(v) && !Num.isFinite(v) && !Num.isNaN(v));
    assert.ok(!Num.isInteger(v) && !Num.isSafeInteger(v));
  }
  assert.ok(Num.isNumber(NaN) && Num.isNaN(NaN));
  assert.ok(Num.isNumber(Infinity) && !Num.isFinite(Infinity));
  assert.ok(Num.isFinite(0.5) && !Num.isInteger(0.5));
  assert.ok(Num.isSafeInteger(-max) && Num.isSafeInteger(max));
  assert.ok(Num.isInteger(max + 1) && !Num.isSafeInteger(max + 1));
});

test("sign checks exclude both zeroes and ranges include both endpoints", () => {
  for (const v of [0, -0, NaN]) assert.ok(!Num.isPositive(v) && !Num.isNegative(v));
  assert.ok(Num.isNegative(-Infinity) && Num.isPositive(Infinity));
  const range = { min: -2, max: 1 };
  for (const v of [-2, 0, 1]) assert.ok(Num.isBetween(v, range));
  for (const v of [-3, 2, NaN]) assert.ok(!Num.isBetween(v, range));
  assert.ok(!Num.isBetween(0, { min: 1, max: -1 }));
});

test("floorToMultiple rounds toward negative infinity", () => {
  assert.equal(Num.floorToMultiple(125, 60).getOrThrow(), 120);
  assert.equal(Num.floorToMultiple(-61, 60).getOrThrow(), -120);
  assert.equal(Num.floorToMultiple(-60, 60).getOrThrow(), -60);
  assert.equal(Num.floorToMultiple(1.4, 0.25).getOrThrow(), 1.25);
  assert.equal(Num.floorToMultiple(-Number.MIN_VALUE, 60).getOrThrow(), -60);
  invalid(Num.floorToMultiple(-Number.MAX_VALUE, Number.MAX_VALUE * 0.75), "result");
  for (const v of [Infinity, -Infinity, NaN]) invalid(Num.floorToMultiple(v, 1), "v");
  for (const step of [0, -1, Infinity, NaN]) invalid(Num.floorToMultiple(1, step), "step");
});

test("integer division rounds ties upward and matches exact integer arithmetic", () => {
  for (const n of [0, 1, 4, 5, 6, max - 1, max]) {
    for (const d of [1, 2, 3, 10, max]) {
      const expected = (2n * BigInt(n) + BigInt(d)) / (2n * BigInt(d));
      assert.equal(Num.divideRoundHalfCeil(n, d).getOrThrow(), Number(expected));
    }
  }
});

test("invalid integer operands identify the failing parameter", () => {
  for (const v of [0.1, max + 1, Infinity, NaN]) {
    invalid(Num.divideRoundHalfCeil(v, 1), "numerator");
  }
  invalid(Num.divideRoundHalfCeil(-1, 1), "numerator");
  for (const v of [0, -1, 0.1, max + 1, Infinity, NaN]) {
    invalid(Num.divideRoundHalfCeil(2, v), "denominator");
  }
});

test("plain aggregates preserve JavaScript arithmetic and checked variants reject non-finite values", () => {
  const total: number = Num.sum([Number.MAX_VALUE, Number.MAX_VALUE]);
  assert.equal(total, Infinity);
  assert.ok(Number.isNaN(Num.sumBy([1], () => NaN)));
  assert.ok(Number.isNaN(Num.product([0, Infinity])));
  assert.equal(Num.sumChecked([1, 2]).getOrThrow(), 3);
  assert.equal(Num.sumByChecked([1, 2], n => n * 2).getOrThrow(), 6);
  assert.equal(Num.productChecked([2, 3]).getOrThrow(), 6);
  assert.equal(Num.sum([]), 0);
  assert.equal(Num.sum(new Set([2, -1, 0.5])), 1.5);
  assert.equal(Num.sumBy([{ n: 2 }, { n: 4 }].values(), item => item.n), 6);
  invalid(Num.sumChecked([1, NaN]), "value");
  invalid(Num.sumChecked([Number.MAX_VALUE, Number.MAX_VALUE]), "result");
  invalid(Num.sumByChecked([0, 1], n => n === 0 ? Infinity : assert.fail()), "value");
  const cause = Error("bug");
  assert.throws(() => Num.sumBy([1], () => { throw cause; }), e => isPanic(e) && e.cause === cause);
});

test("zeroPad counts digits independently of the sign", () => {
  assert.equal(Num.zeroPad(-7, 3).getOrThrow(), "-007");
  assert.equal(Num.zeroPad(123, 2).getOrThrow(), "123");
  assert.equal(Num.zeroPad(0, 0).getOrThrow(), "0");
  invalid(Num.zeroPad(1.2, 2), "v");
  for (const width of [-1, NaN, max]) invalid(Num.zeroPad(1, width), "width");
});

test("strict decimal parsing distinguishes syntax and unsafe integers", () => {
  assert.equal(Num.parse("-.25e+2").getOrThrow(), -25);
  assert.equal(Num.parseInteger("+001").getOrThrow(), 1);
  assert.equal(Num.parseInteger(String(max)).getOrThrow(), max);
  for (const text of ["", " ", " 2", "2\n", "Infinity", "NaN", "0xff", "2kg", "1e309"]) {
    const error = unwrapError(Num.parse(text));
    assert.ok(error instanceof Num.ParseError);
    assert.equal(error.input, text);
  }
  for (const text of ["1.0", "1e2", String(max + 1)]) assertError(Num.parseInteger(text));
});

test("parity, divisibility and powers above 32 bits", () => {
  assert.ok(Num.isOdd(-max) && Num.isEven(-2));
  assert.ok(!Num.isOdd(0.5) && !Num.isEven(Infinity));
  assert.ok(Num.isMultipleOf(0.3, 0.1));
  assert.ok(!Num.isMultipleOf(0, 0) && !Num.isMultipleOf(3, 2));
  assert.ok(Num.isPowerOfTwo(1) && Num.isPowerOfTwo(2 ** 45));
  assert.ok(!Num.isPowerOfTwo(0) && !Num.isPowerOfTwo(max));
  assert.equal(Num.nextPow2(8).getOrThrow(), 8);
  assert.equal(Num.nextPow2(2 ** 45 + 1).getOrThrow(), 2 ** 46);
  assert.equal(Num.nextPow2(max).getOrThrow(), 2 ** 53);
  invalid(Num.nextPow2(0), "v");
});

test("comparison orders NaN last and clamp rejects reversed bounds", () => {
  assert.equal(Num.compare(-0, 0), 0);
  assert.equal(Num.compare(NaN, NaN), 0);
  assert.equal(Num.compare(Infinity, NaN), -1);
  assert.equal(Num.compare(2, 1), 1);
  const bounds = { min: -1, max: 5 };
  assert.deepEqual([-2, 0, 6].map(v => Num.clamp(v, bounds).getOrThrow()), [-1, 0, 5]);
  invalid(Num.clamp(1, { min: 2, max: 1 }), "max");
  invalid(Num.clamp(NaN, bounds), "v");
});

test("division, signed remainder and non-negative modulo", () => {
  assert.equal(Num.divide(3, 2).getOrThrow(), 1.5);
  invalid(Num.divide(1, -0), "denominator");
  invalid(Num.divide(Number.MAX_VALUE, 0.1), "result");
  assert.equal(Num.remainder(-7, 3).getOrThrow(), -1);
  assert.equal(Num.remainder(-4, 2).getOrThrow(), -0);
  assert.equal(Num.remainder(0.3, -0.1).getOrThrow(), 0);
  assert.equal(Num.modulo(-7, 3).getOrThrow(), 2);
  assert.equal(Num.modulo(-0.7, 0.2).getOrThrow(), 0.1);
  assert.equal(Num.modulo(7e-8, 2e-8).getOrThrow(), 1e-8);
  invalid(Num.remainder(1, 0), "divisor");
  invalid(Num.modulo(1, -1), "modulus");
});

test("decimal ties round toward positive infinity", () => {
  assert.equal(Num.round(1.005, 2).getOrThrow(), 1.01);
  assert.equal(Num.round(-1.005, 2).getOrThrow(), -1);
  assert.equal(Num.round(5e-7, 6).getOrThrow(), 1e-6);
  assert.equal(Num.round(1.25, max).getOrThrow(), 1.25);
  assert.equal(Num.floorToMultiple(0.3, 0.1).getOrThrow(), 0.3);
  assert.equal(Num.ceilToMultiple(-11, 5).getOrThrow(), -10);
  assert.equal(Num.roundToMultiple(-15, 10).getOrThrow(), -10);
  assert.equal(Num.roundToMultiple(0.15, 0.1).getOrThrow(), 0.2);
  invalid(Num.round(1, -1), "decimals");
  invalid(Num.ceilToMultiple(1, 0), "step");
  invalid(Num.roundToMultiple(NaN, 2), "v");
});

test("common factors handle zero, signs and unsafe products", () => {
  assert.equal(Num.gcd(-54, 24).getOrThrow(), 6);
  assert.equal(Num.gcd(0, 0).getOrThrow(), 0);
  assert.equal(Num.lcm(-6, 8).getOrThrow(), 24);
  assert.equal(Num.lcm(0, 0).getOrThrow(), 0);
  assert.equal(Num.lcm(max, max).getOrThrow(), max);
  invalid(Num.lcm(max, 2), "result");
  invalid(Num.gcd(1, 1.5), "other");
});

test("product and average support single-pass iterators", () => {
  assert.equal(Num.product([]), 1);
  assert.equal(Num.product([2, -3, 4].values()), -24);
  invalid(Num.productChecked([Number.MAX_VALUE, 2]), "result");
  invalid(Num.productChecked([0, Infinity]), "value");
  assert.equal(Num.average(new Set([1, 2, 3])).getOrThrow(), 2);
  assert.equal(Num.average([Number.MAX_VALUE, -Number.MAX_VALUE]).getOrThrow(), 0);
  invalid(Num.average([]), "count");
  invalid(Num.average([1, NaN]), "value");
});

test("averageBy validates projections and preserves callback failures", () => {
  assert.equal(Num.averageBy([{ n: 2 }, { n: 5 }], row => row.n).getOrThrow(), 3.5);
  invalid(Num.averageBy([Infinity], n => n), "value");
  assert.throws(() => Num.averageBy([1], () => { throw Error("bug"); }), isPanic);
});

test("median handles odd and even lengths and avoids overflow", () => {
  assert.equal(Num.median([3, 1, 2]).getOrThrow(), 2);
  assert.equal(Num.median([4, 1, 3, 2]).getOrThrow(), 2.5);
  assert.equal(Num.median([Number.MAX_VALUE, Number.MAX_VALUE]).getOrThrow(), Number.MAX_VALUE);
  invalid(Num.median([]), "count");
  invalid(Num.median([NaN]), "value");
});

test("checked projections stop at the first invalid value and close the source", () => {
  for (const aggregate of [Num.sumByChecked, Num.averageBy]) {
    let closed = false;
    function* source() {
      try {
        yield 2;
        yield NaN;
        assert.fail("read past the invalid value");
      } finally {
        closed = true;
      }
    }
    invalid(aggregate(source(), n => n), "value");
    assert.ok(closed);
  }
});

test("formatFixed places the decimal without floating-point division", () => {
  assert.equal(Num.formatFixed, direct.formatFixed);
  assert.equal(Num.parseFixed, direct.parseFixed);
  assert.equal(Num.formatFixed(115, 2).getOrThrow(), "1.15");
  assert.equal(Num.formatFixed(333_333, 6).getOrThrow(), "0.333333");
  assert.equal(Num.formatFixed(-5, 2).getOrThrow(), "-0.05");
  assert.equal(Num.formatFixed(100, 2).getOrThrow(), "1.00");
  assert.equal(Num.formatFixed(-42, 0).getOrThrow(), "-42");
  assert.equal(Num.formatFixed(max, 2).getOrThrow(), "90071992547409.91");
  invalid(Num.formatFixed(max + 1, 1), "scaled");
  for (const d of [-1, 1.5, max]) invalid(Num.formatFixed(1, d), "decimals");
});

test("fixed parsing scales exactly and bounds padding before allocation", () => {
  for (const n of [-max, -115, 0, 1, max]) {
    for (const places of [0, 2, 6, 20]) {
      assert.equal(Num.parseFixed(Num.formatFixed(n, places).getOrThrow(), places).getOrThrow(), n);
    }
  }
  assert.equal(Num.parseFixed("+001.20", 2).getOrThrow(), 120);
  assert.equal(Num.parseFixed("-0.00", 2).getOrThrow(), 0);
  assert.equal(Num.parseFixed("1.2", 2).getOrThrow(), 120);
  assert.equal(Num.parseFixed("0", max).getOrThrow(), 0);
  for (const text of ["", ".5", " 1", "1.234", "1.200", "1e2", "1.", "90071992547409.92"]) {
    const r = Num.parseFixed(text, 2);
    assert.ok(unwrapError(r) instanceof Num.ParseError);
  }
  assertError(Num.parseFixed("1", max));
  const r = Num.parseFixed("1", -1);
  assert.ok(unwrapError(r) instanceof Num.InvalidNumberError);
});
