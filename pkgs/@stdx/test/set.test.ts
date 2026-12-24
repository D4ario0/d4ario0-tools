import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { Set as S } from "@d4ario0/stdx";
import { Result, Equals, isPanic } from "@d4ario0/stdx";
import * as direct from "@d4ario0/stdx/set";

test("native sets and immutable updates preserve insertion order", () => {
  assert.equal(S.of, direct.of);
  assert.equal(S.make, S.of);
  assert.ok(S.isEmpty(S.empty()));
  const a = S.of(1, 2, 1, 3);
  assert.ok(a instanceof S.ImmutableSet);
  assert.ok(a.toSet() instanceof Set);
  assert.equal(S.size(a), 3);
  assert.ok(S.has(a, 1));
  assert.equal(S.add(a, 1), a);
  assert.equal(S.remove(a, 4), a);
  assert.deepEqual([...S.values(S.toggle(S.toggle(a, 2), 2))], [1, 3, 2]);
  assert.deepEqual(S.toArray(a), [1, 2, 3]);
  assert.deepEqual(S.toArray(S.from("aba")), ["a", "b"]);
});

test("set algebra keeps left order and uses native equality", () => {
  const key = {};
  const a = S.of(key, NaN, 0, 4);
  const b = new Set([-0, NaN, 3]);
  assert.deepEqual([...S.union(a, b)], [key, NaN, 0, 4, 3]);
  assert.deepEqual([...S.intersection(a, b)], [NaN, 0]);
  assert.deepEqual([...S.difference(a, b)], [key, 4]);
  assert.deepEqual([...S.symmetricDifference(a, b)], [key, 4, 3]);
  assert.ok(S.isDisjoint(a, S.of({})));
  assert.ok(!S.isDisjoint(a, b));
  assert.ok(S.isSubset(S.empty(), a));
  assert.ok(S.isSuperset(a, S.of(key)));
  assert.ok(S.equals(a, S.of(4, -0, NaN, key)));
  assert.ok(!Equals.equals(a, S.of(4, -0, NaN, {})));
  assert.ok(!S.isSubset(a, b));
});

test("transformations deduplicate, narrow, guard callbacks and skip errors", () => {
  const mixed = S.of(1, "skip", 2, 3);
  const numbers: ReadonlySet<number> = S.filter(mixed, (n) => typeof n === "number");
  assert.deepEqual([...S.map(numbers, (n) => n % 2)], [1, 0]);
  assert.deepEqual([...S.flatMap(numbers, (n) => [n, n + 1])], [1, 2, 3, 4]);
  assert.deepEqual(
    [...S.filterMap(mixed, (n) => (typeof n === "number" ? Result.ok(n % 2) : Result.error("bad")))],
    [1, 0],
  );
  assert.equal(
    S.reduce(numbers, 0, (sum, n) => sum + n),
    6,
  );
  assert.throws(
    () =>
      S.flatMap(numbers, () => {
        throw Error();
      }),
    isPanic,
  );
});
