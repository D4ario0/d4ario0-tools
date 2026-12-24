import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { BigInt as Big, isPanic } from "@d4ario0/stdx";
import * as BigIntPath from "@d4ario0/stdx/big-int";

test("BigInt is reachable from the root and its subpath", () => {
  assert.equal(Big.gcd, BigIntPath.gcd);
});

test("abs, gcd and lcm", () => {
  assert.equal(Big.abs(-5n), 5n);
  assert.equal(Big.abs(0n), 0n);
  assert.equal(Big.gcd(-54n, 24n), 6n);
  assert.equal(Big.gcd(0n, 0n), 0n);
  assert.equal(Big.gcd(0n, -7n), 7n);
  assert.equal(Big.lcm(6n, -8n), 24n);
  assert.equal(Big.lcm(0n, 5n), 0n);
  assert.equal(Big.lcm(10n ** 20n, 3n), 3n * 10n ** 20n);
});

test("pow10 rejects negative and fractional exponents with Panic", () => {
  assert.equal(Big.pow10(0), 1n);
  assert.equal(Big.pow10(30), 10n ** 30n);
  for (const bad of [-1, 1.5, NaN]) assert.throws(() => Big.pow10(bad), isPanic);
});

test("divide by zero is a Panic", () => {
  assert.throws(() => Big.divide(1n, 0n, "halfEven"), isPanic);
});

// Exact quotients 3.5, 2.5, 7/3 ≈ 2.33 and 8/3 ≈ 2.67, each with both signs, against every mode.
const cases: Array<[bigint, bigint]> = [[7n, 2n], [5n, 2n], [7n, 3n], [8n, 3n]];
const expected: Record<Big.Rounding, (q: number) => number> = {
  down: Math.trunc,
  up: q => Math.sign(q) * Math.ceil(Math.abs(q)),
  floor: Math.floor,
  ceil: Math.ceil,
  halfUp: q => Math.sign(q) * Math.floor(Math.abs(q) + 0.5),
  halfDown: q => Math.sign(q) * Math.ceil(Math.abs(q) - 0.5),
  halfEven: q => {
    const f = Math.floor(q), diff = q - f;
    return diff < 0.5 ? f : diff > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1;
  },
  halfCeil: q => Math.floor(q + 0.5),
  halfFloor: q => Math.ceil(q - 0.5),
};

for (const mode of Object.keys(expected) as Big.Rounding[]) {
  test(`divide rounds with ${mode} for every sign combination`, () => {
    for (const [n, d] of cases) {
      for (const [a, b] of [[n, d], [-n, d], [n, -d], [-n, -d]] as const) {
        const want = expected[mode](Number(a) / Number(b));
        assert.equal(Big.divide(a, b, mode), globalThis.BigInt(want), `${a} / ${b} ${mode}`);
      }
    }
    assert.equal(Big.divide(6n, -3n, mode), -2n);
  });
}
