import { assertError, unwrapError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { test, expectTypeOf } from "vite-plus/test";
import { Random } from "@d4ario0/stdx";
import * as direct from "@d4ario0/stdx/random";

test("random generators replay independently with string and numeric seeds", () => {
  assert.equal(direct.withSeed, Random.withSeed);
  const draw = (r: Random.Random) => [
    r.next(), r.nextBoolean(), r.nextInt(),
    r.nextBetween(-1, 1).getOrThrow(), r.nextIntBetween(1, 6).getOrThrow(),
    r.choice(new Set(["x", "y"])), r.shuffle([1, 2, 3]),
  ];
  for (const seed of [0, 42, "sample"]) {
    const a = Random.withSeed(seed);
    const b = Random.withSeed(seed);
    const sequence = [draw(a), draw(a)];
    draw(Random);
    assert.deepEqual(sequence, [draw(b), draw(b)]);
    assert.notDeepEqual(sequence[0], sequence[1]);
  }
  assert.notDeepEqual(draw(Random.withSeed("a")), draw(Random.withSeed("b")));
});

test("draws respect fractional, half-open and extreme ranges", () => {
  const r = Random.withSeed("bounds");
  const seen = new Set<number>();
  for (let i = 0; i < 256; i++) {
    const value = r.next();
    assert.ok(value >= 0 && value < 1);
    assert.equal(typeof r.nextBoolean(), "boolean");
    assert.ok(Number.isSafeInteger(r.nextInt()));
    const wide = r.nextBetween(-Number.MAX_VALUE, Number.MAX_VALUE).getOrThrow();
    assert.ok(wide >= -Number.MAX_VALUE && wide < Number.MAX_VALUE);
    assert.equal(r.nextBetween(1, 1 + Number.EPSILON).getOrThrow(), 1);
    seen.add(r.nextIntBetween(-1.9, 1.9).getOrThrow());
    assert.equal(r.nextIntBetween(0.1, 2.9, { halfOpen: true }).getOrThrow(), 1);
    const large = r.nextIntBetween(1, 2 ** 52 + 1).getOrThrow();
    assert.ok(large >= 1 && large <= 2 ** 52 + 1);
  }
  assert.deepEqual(seen, new Set([-1, 0, 1]));
  assert.equal(Random.nextIntBetween(5, 5).getOrThrow(), 5);
});

test("invalid bounds produce typed failures and empty choices return undefined", () => {
  for (const [a, b] of [[2, 1], [NaN, 1], [-Infinity, 0], [0, Infinity]] as const) {
    assertError(Random.nextBetween(a, b));
    assertError(Random.nextIntBetween(a, b));
  }
  assertError(Random.nextBetween(1, 1));
  assertError(Random.nextIntBetween(0.1, 0.9));
  assertError(Random.nextIntBetween(1, 1, { halfOpen: true }));
  const invalid = Random.nextIntBetween(0, 2 ** 53);
  assert.ok(unwrapError(invalid) instanceof Random.InvalidRangeError);
  const empty = Random.choice([]);
  assert.equal(empty, undefined);
});

test("collections support iterable inputs and preserve duplicates and undefined", () => {
  const input = Object.freeze([1, 3, 1, 2]);
  assert.deepEqual(Random.shuffle(input).sort(), [1, 1, 2, 3]);
  assert.deepEqual(Random.shuffle([]), []);
  assert.equal(Random.choice([undefined]), undefined);
  assert.equal(Random.choice(new Set([42])), 42);
});

test("choice only promises an element for nonempty tuples", () => {
  expectTypeOf(Random.choice(["a", "b"])).toEqualTypeOf<"a" | "b">();
  expectTypeOf(Random.withSeed(0).choice(new Set<number>())).toEqualTypeOf<number | undefined>();
  const items: string[] = [];
  expectTypeOf(Random.choice(items)).toEqualTypeOf<string | undefined>();
});

test("invalid bounds leave the seeded sequence untouched", () => {
  const r = Random.withSeed(42);
  assertError(r.nextBetween(1, 0));
  assertError(r.nextIntBetween(0, 0, { halfOpen: true }));
  assert.equal(r.next(), Random.withSeed("42").next());
});
