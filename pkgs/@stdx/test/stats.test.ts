import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { Stats } from "@d4ario0/stdx";

const ok = <T>(result: { getOrThrow(): T }) => result.getOrThrow();
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, a + " vs " + b);

test("variance and deviation, population and sample", () => {
  const data = [2, 4, 4, 4, 5, 5, 7, 9];
  assert.equal(ok(Stats.variance(data)), 4);
  assert.equal(ok(Stats.stdDev(data)), 2);
  near(ok(Stats.sampleVariance(data)), 32 / 7);
  near(ok(Stats.sampleStdDev(data)), Math.sqrt(32 / 7));
  assert.equal(ok(Stats.variance([5])), 0);
});

test("variance stays accurate for a large mean", () => {
  near(ok(Stats.variance([1e9 + 1, 1e9 + 2, 1e9 + 3])), 2 / 3);
});

test("percentile interpolates between ranks", () => {
  const data = [5, 1, 4, 2, 3];
  assert.equal(ok(Stats.percentile(data, 0)), 1);
  assert.equal(ok(Stats.percentile(data, 100)), 5);
  assert.equal(ok(Stats.percentile(data, 50)), 3);
  near(ok(Stats.percentile(data, 90)), 4.6);
  assert.equal(ok(Stats.percentile([1, 2, 3, 4], 50)), 2.5);
  assert.deepEqual(data, [5, 1, 4, 2, 3]);
});

test("mode returns every most frequent value in order", () => {
  assert.deepEqual(ok(Stats.mode([3, 1, 3, 2, 1])), [1, 3]);
  assert.deepEqual(ok(Stats.mode([7])), [7]);
  assert.deepEqual(ok(Stats.mode([0, -0, 1])), [0]);
});

test("covariance and correlation", () => {
  assert.equal(ok(Stats.covariance([1, 2, 3], [2, 4, 6])), 4 / 3 * 1);
  near(ok(Stats.correlation([1, 2, 3, 4], [2, 4, 6, 8])), 1);
  near(ok(Stats.correlation([1, 2, 3, 4], [8, 6, 4, 2])), -1);
  assert.equal(Stats.correlation([1, 1, 1], [1, 2, 3]).error?.kind, "InvalidInput");
  assert.equal(Stats.covariance([1, 2], [1]).error?.kind, "InvalidInput");
});

test("invalid input is an error value, never NaN", () => {
  assert.equal(Stats.variance([]).error?.kind, "EmptyInput");
  assert.equal(Stats.sampleVariance([1]).error?.kind, "EmptyInput");
  assert.equal(Stats.percentile([], 50).error?.kind, "EmptyInput");
  assert.equal(Stats.mode([]).error?.kind, "EmptyInput");
  assert.equal(Stats.variance([1, NaN]).error?.kind, "InvalidInput");
  assert.equal(Stats.mode([Infinity]).error?.kind, "InvalidInput");
  assert.equal(Stats.percentile([1], 101).error?.kind, "InvalidInput");
  assert.equal(Stats.percentile([1], NaN).error?.kind, "InvalidInput");
  assert.equal(Stats.variance([1e308, -1e308]).error?.kind, "InvalidInput");
});

test("iterables are consumed once", () => {
  function* gen() { yield 1; yield 2; yield 3; }
  assert.equal(ok(Stats.percentile(gen(), 50)), 2);
});
