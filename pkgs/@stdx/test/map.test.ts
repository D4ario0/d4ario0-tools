import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { Map as M } from "@d4ario0/stdx";
import { Result, isPanic } from "@d4ario0/stdx";
import * as direct from "@d4ario0/stdx/map";

test("constructors preserve native key identity and insertion order", () => {
  assert.equal(direct.of, M.of);
  assert.equal(M.make, M.of);
  assert.ok(M.isEmpty(M.empty()));
  const key = {};
  const v = M.of([key, 1], [NaN, 2], [key, 3]);
  assert.ok(v instanceof M.ImmutableMap);
  assert.ok(v.toMap() instanceof Map);
  assert.equal(M.size(v), 2);
  assert.equal(M.get(v, NaN), 2);
  assert.equal(M.has(v, {}), false);
  assert.deepEqual([...M.keys(v)], [key, NaN]);
  assert.deepEqual([...M.values(v)], [3, 2]);
  assert.deepEqual([...M.entries(M.from(v))], [...v]);
});

test("lookups and updates distinguish undefined from missing", () => {
  const v = new Map<string, number | undefined>([["x", undefined]]);
  assert.equal(
    M.getOrElse(v, "x", () => assert.fail()),
    undefined,
  );
  assert.equal(
    M.getOrElse(v, "missing", () => 5),
    5,
  );
  assert.equal(
    M.modify(v, "missing", () => assert.fail()),
    v,
  );
  assert.equal(M.remove(v, "missing"), v);
  assert.equal(M.set(v, "x", undefined), v);
  const next = M.upsert(v, "x", 10, (n) => n ?? 1);
  assert.equal(M.get(next, "x"), 1);
  const added = M.upsert(next, "y", 2, () => assert.fail());
  assert.deepEqual([...M.remove(added, "x")], [["y", 2]]);
  assert.deepEqual(
    [...M.set(added, "x", 3)],
    [
      ["x", 3],
      ["y", 2],
    ],
  );
  assert.deepEqual([...v], [["x", undefined]]);
});

test("record round trip handles symbols, numeric keys and __proto__ safely", () => {
  const id = Symbol();
  const record = { [id]: 1, 2: 3, ["__proto__"]: 4 };
  Object.defineProperty(record, "hidden", { value: 5 });
  const v = M.fromRecord(record);
  assert.equal(M.get(v, "2"), 3);
  const copy = M.toRecord(v);
  assert.equal(copy[id], 1);
  assert.deepEqual(copy, record);
  assert.equal(Object.getPrototypeOf(copy), Object.prototype);
  assert.deepEqual(M.toRecord(M.of([2, "two"])), { "2": "two" });
});

test("map operations preserve order and resolve collisions explicitly", () => {
  const a = M.of(["a", 1], ["b", 2]);
  const b = M.of(["b", 4], ["c", 3]);
  assert.deepEqual(
    [...M.union(a, b)],
    [
      ["a", 1],
      ["b", 4],
      ["c", 3],
    ],
  );
  assert.deepEqual([...M.intersection(a, b)], [["b", 2]]);
  assert.deepEqual([...M.difference(a, b)], [["a", 1]]);
  assert.deepEqual(
    [...M.mergeWith(a, b, (x, y) => x + y)],
    [
      ["a", 1],
      ["b", 6],
      ["c", 3],
    ],
  );
  assert.deepEqual([...M.mapKeys(a, () => "x")], [["x", 2]]);
  assert.deepEqual(
    [...M.map(a, (n, k) => k + n)],
    [
      ["a", "a1"],
      ["b", "b2"],
    ],
  );
  assert.equal(
    M.reduce(a, "", (acc, n, k) => acc + k + n),
    "a1b2",
  );
  assert.throws(
    () =>
      M.mergeWith(a, b, () => {
        throw Error();
      }),
    isPanic,
  );
});

test("map filters narrow values and skip typed failures", () => {
  const a = M.of(["a", 1], ["b", "skip"], ["c", 2]);
  const numbers: ReadonlyMap<string, number> = M.filter(a, (n) => typeof n === "number");
  assert.deepEqual(
    [...numbers],
    [
      ["a", 1],
      ["c", 2],
    ],
  );
  assert.deepEqual(
    [...M.filterMap(a, (n) => (typeof n === "number" ? Result.ok(n * 2) : Result.error("bad")))],
    [
      ["a", 2],
      ["c", 4],
    ],
  );
  assert.throws(
    () =>
      M.filterMap(a, () => {
        throw Error();
      }),
    isPanic,
  );
});
