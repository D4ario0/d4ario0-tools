import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { Map as Maps, Set as Sets } from "@d4ario0/stdx";
import { Arr, Equals, Result, isPanic } from "@d4ario0/stdx";

test("map chains isolate native data and preserve type guards and iteration", () => {
  const raw = new Map([
    ["apple", 10],
    ["pear", 5],
  ]);
  const prices = Maps.from(raw);
  raw.clear();
  const doubled = prices
    .set("banana", 20)
    .map((n) => n * 2)
    .filter((n) => n > 15);
  assert.deepEqual(doubled.toRecord(), { apple: 20, banana: 40 });
  assert.deepEqual(
    prices
      .modify("apple", (n) => n + 1)
      .filter((n) => n > 5)
      .values()
      .toArray(),
    [11],
  );
  const native = prices.toMap();
  native.clear();
  assert.equal(prices.size, 2);
  assert.equal(prices.set("apple", 10), prices);
  prices.forEach((_, __, view) => assert.equal(view, prices));
  const narrowed: ReadonlyMap<string, number> = Maps.make(["a", 1], ["b", "x"]).filter(
    (n) => typeof n === "number",
  );
  assert.equal(narrowed.get("a"), 1);
  assert.deepEqual(
    Maps.empty<string, number>()
      .set("x", 1)
      .mergeWith(new Map([["x", 2]]), (a, b) => a + b)
      .toArray(),
    [["x", 3]],
  );
  assert.ok(Equals.equals(prices, Maps.make(["pear", 5], ["apple", 10])));
  assert.ok(!Equals.equals(prices, doubled));
});

test("set chains keep stable order, guard callbacks and return mutable copies", () => {
  const raw = new Set(["read", "write"]);
  const permissions = Sets.from(raw);
  raw.clear();
  const next = permissions.add("admin").difference(Sets.make("write"));
  assert.deepEqual(next.toArray(), ["read", "admin"]);
  assert.ok(next.isSubset(permissions.union(new Set(["admin"]))));
  next.toSet().clear();
  assert.equal(next.size, 2);
  assert.equal(permissions.add("read"), permissions);
  assert.ok(Equals.equals(permissions, Sets.make("write", "read")));
  assert.ok(Equals.equals([permissions], [Sets.make("read", "write")]));
  const result = Sets.make(1, "x", 2)
    .filter((n) => typeof n === "number")
    .flatMap((n) => [n, n + 1])
    .filterMap((n) => (n === 1 ? Result.error("skip") : Result.ok(n)));
  assert.deepEqual(result.toArray(), [2, 3]);
  assert.throws(
    () =>
      result.map(() => {
        throw Error("bad");
      }),
    isPanic,
  );
});

test("public constructor examples infer chain types", () => {
  const record = Maps.make(["apple", 10], ["pear", 5])
    .set("banana", 20)
    .map((price) => price * 2)
    .filter((price) => price > 15)
    .toRecord();
  assert.deepEqual(record, { apple: 20, banana: 40 });
  const prices = Maps.make(["apple", 10], ["pear", 5])
    .modify("apple", (n) => n + 1)
    .filter((price) => price > 5)
    .values()
    .toArray();
  assert.deepEqual(prices, [11]);
  assert.deepEqual(Sets.make("read", "write").add("admin").difference(Sets.make("write")).toArray(), [
    "read",
    "admin",
  ]);
});

test("map equality shares the traversal across cycles and deep values", () => {
  const cyclic = (value: number) => {
    const node: { value: number; parent?: unknown } = { value };
    const map = Maps.make(["node", node]);
    node.parent = map;
    return map;
  };
  assert.ok(Equals.equals(cyclic(1), cyclic(1)));
  assert.ok(!Equals.equals(cyclic(1), cyclic(2)));
  assert.ok(!Equals.equals(Maps.make(["a", undefined]), Maps.make(["b", undefined])));
  const nested = () => {
    let value: unknown = 0;
    for (let i = 0; i < 1000; i++) value = Maps.make(["next", value]);
    return value;
  };
  assert.ok(Equals.equals(nested(), nested()));
});

test("native array conversions can be wrapped without sharing mutable storage", () => {
  const native = Arr.make("a", "b").zip(Arr.make(1, 2)).toMap();
  const keys = Arr.make("a", "b").toSet();
  assert.ok(native instanceof Map && keys instanceof Set);
  const map = Maps.from(native);
  const set = Sets.from(keys);
  native.clear();
  keys.clear();
  assert.equal(map.size, 2);
  assert.equal(set.size, 2);
});
