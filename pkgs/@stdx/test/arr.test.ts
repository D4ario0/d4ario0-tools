import { assertError, unwrapError } from "@d4ario0/stdx/Testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { Arr, Num, Result, isPanic } from "@d4ario0/stdx";
import * as direct from "@d4ario0/stdx/Arr";

const fail = (): never => { throw Error("callback"); };

test("length checks narrow readonly arrays", () => {
  assert.equal(direct.only, Arr.only);
  const xs: readonly number[] = [1, 2];
  assert.ok(Arr.isNonEmpty(xs));
  assert.ok(Arr.hasAtLeast(xs, 2));
  const pair: readonly [number, number, ...number[]] = xs;
  assert.equal(Arr.only(pair), undefined);
  assert.equal(Arr.only([]), undefined);
  assert.equal(Arr.only([0]), 0);
  assert.equal(Arr.hasAtLeast([], 1), false);
  assert.equal(Arr.hasAtLeast(xs, -1), false);
});

test("range builds items from an index", () => {
  assert.deepEqual(Arr.range(3, i => i * i), [0, 1, 4]);
  assert.deepEqual(Arr.range(0, i => i), []);
  assert.deepEqual(Arr.range(-1, i => i), []);
  assert.throws(() => Arr.range(1, fail), /Arr\.range threw/);
});

test("partitions and groups retain union variants", () => {
  type A = { kind: "a"; x: number };
  type B = { kind: "b"; y: string };
  const rows: readonly (A | B)[] = [{ kind: "a", x: 2 }, { kind: "b", y: "!" }];
  const [a, b]: [A[], B[]] = Arr.partition(rows, row => row.kind === "a");
  assert.deepEqual([a, b], [[rows[0]], [rows[1]]]);
  const groups = Arr.groupByProp(rows, "kind");
  const first: A | undefined = groups.a?.[0];
  assert.equal(first, rows[0]);
  if (groups.b) {
    const values: [B, ...B[]] = groups.b;
    assert.deepEqual(values, b);
  }
  assert.deepEqual(Arr.groupByProp(rows.slice(0, 1), "kind"), { a });
});

test("keyed operations handle collisions, symbols and inherited names", () => {
  const s = Symbol();
  const keys = [s, "__proto__", "constructor", s];
  assert.deepEqual(Arr.countBy(keys, x => x), { [s]: 2, ["__proto__"]: 1, constructor: 1 });
  assert.deepEqual(Arr.indexBy([1, 2], () => "__proto__"), { ["__proto__"]: 2 });
  assert.deepEqual(Arr.uniqueBy([1, -1, 2, NaN, NaN], Math.abs), [1, 2, NaN]);
  assert.throws(() => Arr.partition(keys, fail), isPanic);
});

test("sorting and single-pass selection use stable precedence", () => {
  const rows = Object.freeze([{ a: 2, b: 1 }, { a: 1, b: 1 }, { a: 1, b: 2 }, { a: 1, b: 2 }]);
  assert.deepEqual(Arr.sortBy(rows, r => r.a, [r => r.b, "desc"]), [rows[2], rows[3], rows[1], rows[0]]);
  assert.equal(Arr.firstBy(rows, r => r.a, [r => r.b, "desc"]), rows[2]);
  assert.equal(Arr.firstBy([], () => 0), undefined);
  assert.throws(() => Arr.sortBy(rows, fail), isPanic);
});

test("batching, splitting and pairing retain boundaries", () => {
  assert.deepEqual(Arr.chunk([1, 2, 3], 2).getOrThrow(), [[1, 2], [3]]);
  assertError(Arr.chunk([], 0));
  assert.deepEqual(Arr.splitWhen([1, 2], x => x === 2), [[1], [2]]);
  assert.deepEqual(Arr.splitWhen([1], () => false), [[1], []]);
  assert.deepEqual(Arr.zip([1, 2], ["a"]), [[1, "a"]]);
  assert.deepEqual(Arr.zipWith([1], [2, 3], (a, b) => a + b), [3]);
});

test("filterMap and partitionMap transform once and preserve each group's order", () => {
  const rows = ["42", "invalid", "0", "abc"] as const;
  const values: number[] = direct.filterMap(rows, Num.parseInteger);
  assert.deepEqual(values, [42, 0]);
  const seen: number[] = [];
  const groups: [number[], number[]] = Arr.partitionMap(rows, (text, index) => {
    seen.push(index);
    return Num.parseInteger(text).mapError(() => index + 1);
  });
  assert.deepEqual(seen, [0, 1, 2, 3]);
  assert.deepEqual(groups, [[42, 0], [2, 4]]);
  assert.deepEqual(Arr.partitionMap([], Num.parseInteger), [[], []]);
  assert.deepEqual(Arr.filterMap(["bad"], Num.parseInteger), []);
  assert.throws(() => Arr.filterMap(rows, fail), isPanic);
  assert.throws(() => Arr.partitionMap(rows, fail), isPanic);
});

test("traverse preserves order and stops at the first error", () => {
  assert.equal(direct.traverse, Arr.traverse);
  assert.deepEqual(Arr.traverse([], Num.parseInteger).getOrThrow(), []);
  assert.deepEqual(Arr.traverse(["4", "0"] as const, Num.parseInteger).getOrThrow(), [4, 0]);
  const seen: number[] = [];
  const result = Arr.traverse(["3", "invalid", "ignored"], (text, index) => {
    seen.push(index);
    return Num.parseInteger(text);
  });
  assert.deepEqual(seen, [0, 1]);
  assert.equal(unwrapError(result).input, "invalid");
  assert.throws(() => Arr.traverse([1], fail), isPanic);
});

test("array chains snapshot inputs and reuse ordered collection operations", () => {
  const source = ["Ada", "Al", "Lin", "Ada"];
  const names = direct.from(source);
  source.length = 0;
  const distinct = names
    .filter((name) => name.length > 2)
    .map((name) => name.toUpperCase())
    .toSet();
  assert.deepEqual([...distinct], ["ADA", "LIN"]);
  assert.deepEqual(
    names
      .uniqueBy((x) => x)
      .sortBy((x) => x.length)
      .toArray(),
    ["Al", "Ada", "Lin"],
  );
  assert.equal(names.at(-1), "Ada");
  const copy = names.toArray();
  copy.pop();
  assert.equal(names.length, 4);
  const [short, long] = names.partition((name) => name.length < 3);
  assert.equal(short.only(), "Al");
  assert.deepEqual(long.chunk(2).getOrThrow().toArray(), [["Ada", "Lin"], ["Ada"]]);
  assert.deepEqual(
    Arr.make(1, "x", 2)
      .filter((x) => typeof x === "number")
      .map((n) => n * 2)
      .toArray(),
    [2, 4],
  );
  assert.deepEqual(Object.fromEntries(Arr.make("a", "b").zip(Arr.make(1, 2)).toMap()), { a: 1, b: 2 });
  assert.deepEqual(
    Arr.empty<number>()
      .append(2)
      .prepend(1)
      .flatMap((n) => [n, n])
      .toArray(),
    [1, 1, 2, 2],
  );
  assert.deepEqual(
    Arr.make(1, 2)
      .traverse((n) => Result.ok(n + 1))
      .getOrThrow()
      .toArray(),
    [2, 3],
  );
  assert.throws(
    () =>
      names.filter(() => {
        throw Error("bad");
      }),
    isPanic,
  );
});

test("shared iterator operations retain array callback diagnostics", () => {
  assert.throws(() => Arr.filterMap([1], fail), /Arr\.filterMap threw/);
  assert.throws(() => Arr.uniqueBy([1], fail), /Arr\.uniqueBy threw/);
  assert.throws(() => Arr.zipWith([1], [1], fail), /Arr\.zipWith threw/);
});

test("zipWith reads only matched items", () => {
  const items = [1, 2];
  Object.defineProperty(items, 1, { get: () => assert.fail("unpaired item") });
  assert.deepEqual(Arr.zipWith(items, [2], (a, b) => a + b), [3]);
  assert.deepEqual(Arr.zipWith([2], items, (a, b) => a + b), [3]);
});
