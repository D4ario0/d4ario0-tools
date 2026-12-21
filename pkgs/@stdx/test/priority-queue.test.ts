import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { isPanic } from "@d4ario0/stdx";
import * as Q from "@d4ario0/stdx/PriorityQueue";

test("heap orders values stably and preserves previous queues", () => {
  const q = Q.fromIterable(
    [
      { n: 2, id: "a" },
      { n: 1, id: "b" },
      { n: 2, id: "c" },
      { n: 1, id: "d" },
    ],
    (a, b) => a.n - b.n,
  );
  const [first, rest] = Q.pop(q)!;
  assert.equal(first.id, "b");
  assert.deepEqual(
    Q.toArray(rest).map((x) => x.id),
    ["d", "a", "c"],
  );
  assert.deepEqual(
    Q.toArray(q).map((x) => x.id),
    ["b", "d", "a", "c"],
  );
  assert.equal(Q.size(q), 4);
  assert.equal(Q.pop(Q.empty<number>((a, b) => a - b)), undefined);
  assert.throws(
    () =>
      Q.fromIterable([1, 2], () => {
        throw Error("bad");
      }),
    isPanic,
  );
});

test("mixed insertions and removals match a stable reference", () => {
  let q = Q.empty<{ n: number; id: number }>((a, b) => a.n - b.n);
  const ref: { n: number; id: number }[] = [];
  for (let i = 0; i < 300; i++) {
    const x = { n: (i * 17) % 13, id: i };
    q = Q.insert(q, x);
    ref.push(x);
    if (i % 3 === 0) {
      ref.sort((a, b) => a.n - b.n || a.id - b.id);
      const [value, rest] = Q.pop(q)!;
      q = rest;
      assert.deepEqual(value, ref.shift());
    }
  }
  assert.deepEqual(
    Q.toArray(q),
    ref.sort((a, b) => a.n - b.n || a.id - b.id),
  );
});

test("invalid comparator output becomes a Panic without changing the original queue", () => {
  const q = Q.insert(Q.empty<number>(() => NaN), 1);
  assert.throws(() => Q.insert(q, 2), isPanic);
  assert.deepEqual(Q.toArray(q), [1]);
});
