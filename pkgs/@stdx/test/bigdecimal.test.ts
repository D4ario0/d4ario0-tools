import { assertError, unwrapError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { Equals, Hash, MathError } from "@d4ario0/stdx";
import * as BigDecimal from "@d4ario0/stdx/big-decimal";

const d = (text: string) => BigDecimal.parse(text).getOrThrow();

test("decimal arithmetic is exact where binary floats are not", () => {
  assert.equal(d("0.1").add(d("0.2")).toString(), "0.3");
  assert.equal(d("19.99").mul(BigDecimal.fromInt(3n)).getOrThrow().toString(), "59.97");
  assert.equal(d("1").sub(d("0.9")).toString(), "0.1");
  assert.equal(BigDecimal.sum([d("0.1"), d("0.2"), d("0.3")]).toString(), "0.6");
  assert.equal(BigDecimal.sum([]).toString(), "0");
});

test("values are normalized so equality and hashing ignore trailing zeros", () => {
  assert.ok(Equals.equals(d("1.50"), d("1.5")));
  assert.ok(Equals.equals(d("100"), d("1e2")));
  assert.ok(!Equals.equals(d("1.5"), d("1.51")));
  assert.equal(Hash.hash(d("2.0")), Hash.hash(d("2")));
  assert.ok(Equals.equals(BigDecimal.make(0n, 5).getOrThrow(), BigDecimal.zero));
  assert.equal(d("-0").toString(), "0");
});

test("parse accepts decimal syntax and rejects everything else", () => {
  assert.equal(d("-1.50e2").toString(), "-150");
  assert.equal(d(".5").toString(), "0.5");
  assert.equal(d("5.").toString(), "5");
  assert.equal(d("1e-3").toString(), "0.001");
  for (const bad of ["", " 1", "1 ", "NaN", "Infinity", "1_0", "0x10", "1e", "--1", "1e999999"]) {
    const result = BigDecimal.parse(bad);
    assertError(result);
    assert.ok(result.error instanceof MathError, bad);
    assert.equal(result.error.kind, "Parse", bad);
  }
});

test("fromNumber uses the shortest spelling and rejects non-finite numbers", () => {
  assert.equal(BigDecimal.fromNumber(0.1).getOrThrow().toString(), "0.1");
  assert.equal(BigDecimal.fromNumber(1e21).getOrThrow().toString(), "1000000000000000000000");
  assertError(BigDecimal.fromNumber(NaN));
  assertError(BigDecimal.fromNumber(Infinity));
  assert.equal(unwrapError(BigDecimal.fromInt(1.5)).kind, "InvalidInput");
  assert.equal(BigDecimal.fromInt(2 ** 53 - 1).getOrThrow().toString(), "9007199254740991");
  assert.equal(BigDecimal.fromInt(10n ** 30n).toString(), "1" + "0".repeat(30));
});

test("division rounds to the requested scale with each mode", () => {
  const div = (a: string, b: string, scale: number, rounding?: BigDecimal.Rounding) =>
    d(a).div(d(b), { scale, rounding }).getOrThrow().toString();
  assert.equal(div("1", "3", 4), "0.3333");
  assert.equal(div("2", "3", 4), "0.6667");
  assert.equal(div("1", "8", 2), "0.12");               // halfEven: tie to even
  assert.equal(div("1", "8", 2, "halfUp"), "0.13");
  assert.equal(div("1", "8", 2, "halfDown"), "0.12");
  assert.equal(div("-1", "8", 2, "halfUp"), "-0.13");
  assert.equal(div("1", "3", 2, "up"), "0.34");
  assert.equal(div("1", "3", 2, "down"), "0.33");
  assert.equal(div("-1", "3", 2, "floor"), "-0.34");
  assert.equal(div("-1", "3", 2, "ceil"), "-0.33");
  assert.equal(div("1234", "1", -2), "1200");
  assert.equal(div("10", "4", 0, "halfEven"), "2");
  assert.equal(div("0.5", "0.25", 3), "2");
});

test("division rejects zero divisors and absurd scales", () => {
  const zero = d("1").div(BigDecimal.zero, { scale: 2 });
  assert.equal(unwrapError(zero).kind, "DivisionByZero");
  const scale = d("1").div(d("3"), { scale: 1.5 });
  assert.equal(unwrapError(scale).kind, "InvalidInput");
});

test("round and toFixed", () => {
  assert.equal(d("2.675").round(2).getOrThrow().toString(), "2.68");   // halfEven: 7 is odd, tie goes up to 8
  assert.equal(d("2.665").round(2).getOrThrow().toString(), "2.66");
  assert.equal(d("2.5").round(0).getOrThrow().toString(), "2");
  assert.equal(d("2.5").round(0, "halfUp").getOrThrow().toString(), "3");
  assert.equal(d("1250").round(-2).getOrThrow().toString(), "1200");
  assert.equal(d("2.5").toFixed(2).getOrThrow(), "2.50");
  assert.equal(d("0").toFixed(3).getOrThrow(), "0.000");
  assert.equal(d("-0.005").toFixed(2, "halfUp").getOrThrow(), "-0.01");
  assert.equal(d("1234.5").toFixed(0, "floor").getOrThrow(), "1234");
  assert.equal(d("7").toFixed(0).getOrThrow(), "7");
  assert.equal(unwrapError(d("1").round(1.5)).kind, "InvalidInput");
  assert.equal(unwrapError(d("1").round(100_001)).kind, "InvalidInput");
  assert.equal(unwrapError(d("1").toFixed(Number.NaN)).kind, "InvalidInput");
  assert.equal(unwrapError(BigDecimal.make(1n, 100_001)).kind, "InvalidInput");
  assert.equal(BigDecimal.make(1999n, 2).getOrThrow().toString(), "19.99");
  // mul checks the summed scale, so chained products cannot push add or sub past the BigInt limit.
  const wide = BigDecimal.make(1n, 100_000).getOrThrow();
  assert.equal(unwrapError(wide.mul(wide)).kind, "InvalidInput");
  assert.equal(unwrapError(wide.mul(d("0.5"))).kind, "InvalidInput"); // 100001 digits
  assert.equal(wide.mul(BigDecimal.fromInt(5n)).getOrThrow().scale, 100_000);
  let squared = d("1e-100000");
  for (let i = 0; i < 3; i++) {
    const next = squared.mul(squared);
    if (!next.ok) break;
    squared = next.value;
  }
  assert.ok(squared.scale <= 100_000);
  assert.equal(squared.add(BigDecimal.fromInt(1n)).scale, 100_000);
});

test("normalization keeps the minimum scale without losing digits", () => {
  const unit = d("1e100000");
  const ten = BigDecimal.make(10n, -100_000).getOrThrow();
  assert.equal(ten.scale, -100_000);
  assert.equal(ten.coefficient, 10n);
  assert.deepEqual(d("10e100000"), ten);
  assert.deepEqual(unit.add(d("9e100000")), ten);
  assert.deepEqual(d("2e100000").mul(d("5")).getOrThrow(), ten);
  assert.equal(unwrapError(unit.mul(unit)).kind, "InvalidInput");
});

test("comparison, sign and conversions", () => {
  assert.equal(d("1.10").compare(d("1.1")), 0);
  assert.equal(d("-2").compare(d("1")), -1);
  assert.equal(d("0.001").compare(d("0.0009")), 1);
  assert.equal(d("-3.5").abs().toString(), "3.5");
  assert.equal(d("3.5").neg().sign(), -1);
  assert.ok(BigDecimal.zero.isZero());
  assert.equal(d("12345.678").toNumber(), 12345.678);
  assert.equal(JSON.stringify({ price: d("9.90") }), '{"price":"9.9"}');
  assert.equal(d("0.00000001").toString(), "0.00000001");
  assert.equal(d("1e-7").toString(), "0.0000001");
});

test("precision beyond double range stays exact", () => {
  const big = d("123456789012345678901234567890.123456789");
  assert.equal(big.add(d("0.000000001")).toString(), "123456789012345678901234567890.12345679");
  assert.equal(big.mul(BigDecimal.one).getOrThrow().toString(), big.toString());
});
