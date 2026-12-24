import { assertError, unwrapError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { Equals, Hash } from "@d4ario0/stdx";
import * as BigDecimal from "@d4ario0/stdx/big-decimal";
import * as Rational from "@d4ario0/stdx/rational";

const r = (text: string) => Rational.parse(text).getOrThrow();

test("fractions stay in lowest terms with a positive denominator", () => {
  assert.equal(Rational.make(6n, -8n).getOrThrow().toString(), "-3/4");
  assert.equal(Rational.make(0n, -5n).getOrThrow().toString(), "0");
  assert.equal(Rational.make(10n, 5n).getOrThrow().toString(), "2");
  assert.ok(Equals.equals(r("2/4"), r("1/2")));
  assert.equal(Hash.hash(r("2/4")), Hash.hash(r("1/2")));
});

test("arithmetic is exact", () => {
  const third = r("1/3");
  assert.equal(third.add(third).add(third).toString(), "1");
  assert.equal(r("1/2").sub(r("1/3")).toString(), "1/6");
  assert.equal(r("2/3").mul(r("3/4")).toString(), "1/2");
  assert.equal(r("1/2").div(r("1/4")).getOrThrow().toString(), "2");
  assert.equal(r("-3/4").inv().getOrThrow().toString(), "-4/3");
  assert.equal(Rational.sum([r("1/2"), r("1/3"), r("1/6")]).toString(), "1");
});

test("zero divisors are reported, not thrown", () => {
  const zero = Rational.fromInt(0n);
  const a = r("1/2").div(zero);
  assert.equal(unwrapError(a).kind, "DivisionByZero");
  assertError(zero.inv());
  assertError(Rational.make(1n, 0n));
  const b = Rational.parse("1/0");
  assert.equal(unwrapError(b).kind, "DivisionByZero");
});

test("parse accepts fractions, integers and decimals", () => {
  assert.equal(r("-6/8").toString(), "-3/4");
  assert.equal(r("5").toString(), "5");
  assert.equal(r("1.25").toString(), "5/4");
  assert.equal(r("1e-2").toString(), "1/100");
  assert.equal(r("2e2").toString(), "200");
  for (const bad of ["", "1/", "/2", "1/-2", "1/2/3", "a/b", " 1/2", "1.5/2"]) {
    const result = Rational.parse(bad);
    assert.equal(unwrapError(result).kind, "Parse", bad);
  }
});

test("comparison and sign", () => {
  assert.equal(r("1/3").compare(r("2/6")), 0);
  assert.equal(r("1/3").compare(r("1/2")), -1);
  assert.equal(r("-1/3").compare(r("-1/2")), 1);
  assert.equal(r("-1/3").sign(), -1);
  assert.equal(r("-1/3").abs().toString(), "1/3");
  assert.ok(Rational.fromInt(0n).isZero());
});

test("conversion to decimals and numbers", () => {
  assert.equal(r("1/3").toBigDecimal(4).getOrThrow().toString(), "0.3333");
  assert.equal(r("2/3").toBigDecimal(4).getOrThrow().toString(), "0.6667");
  assert.equal(r("-1/8").toBigDecimal(2, "halfUp").getOrThrow().toString(), "-0.13");
  assert.equal(r("1/4").toNumber(), 0.25);
  assert.equal(r("-1/3").toNumber(), -1 / 3);
  const big = Rational.make(10n ** 40n, 3n * 10n ** 39n).getOrThrow();
  assert.ok(Math.abs(big.toNumber() - 10 / 3) < 1e-12);
  const tiny = Rational.make(1n, 10n ** 40n).getOrThrow();
  assert.equal(tiny.toNumber(), 1e-40);
});

test("decimals convert to fractions and back exactly", () => {
  const price = BigDecimal.parse("19.99").getOrThrow();
  const asFraction = Rational.fromBigDecimal(price);
  assert.equal(asFraction.toString(), "1999/100");
  assert.ok(Equals.equals(asFraction.toBigDecimal(2).getOrThrow(), price));
  assert.equal(Rational.fromBigDecimal(BigDecimal.parse("1200").getOrThrow()).toString(), "1200");
  assert.equal(unwrapError(Rational.fromInt(1.5)).kind, "InvalidInput");
  assert.equal(Rational.fromInt(7).getOrThrow().toString(), "7");
  assert.equal(unwrapError(asFraction.toBigDecimal(-1)).kind, "InvalidInput");
  assert.equal(unwrapError(asFraction.toBigDecimal(1.5)).kind, "InvalidInput");
  assert.equal(unwrapError(asFraction.toBigDecimal(100_001)).kind, "InvalidInput");
});
