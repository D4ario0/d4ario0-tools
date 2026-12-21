import { assertError } from "@d4ario0/stdx/Testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import * as Graph from "@d4ario0/stdx/Graph";
import * as Trie from "@d4ario0/stdx/Trie";
import * as PriorityQueue from "@d4ario0/stdx/PriorityQueue";

test("trie chains retain earlier roots and prefix order", () => {
  const start = Trie.from(
    new Map([
      ["app", 1],
      ["ape", 2],
    ]),
  );
  const next = start
    .insert("apple", 3)
    .modify("app", (n) => n + 1)
    .remove("ape")
    .map((n) => n * 2);
  assert.deepEqual(next.toEntriesWithPrefix("ap"), [
    ["app", 4],
    ["apple", 6],
  ]);
  assert.equal(start.get("apple"), undefined);
  assert.deepEqual(next.longestPrefixOf("apples"), ["apple", 6]);
  assert.deepEqual(
    Trie.make(["a", 1], ["b", "x"])
      .filter((n) => typeof n === "number")
      .map((n) => n + 1)
      .toArray(),
    [["a", 2]],
  );
});

test("graph chains keep Result errors and immutable snapshots", () => {
  const start = Graph.make("A", "B").addVertex("C");
  const connected = start
    .addEdge("A", "B", 2)
    .flatMap((g) => g.addEdge("B", "C", 3))
    .getOrThrow();
  assert.equal(connected.shortestPath("A", "C").getOrThrow().distance, 5);
  assert.deepEqual(connected.removeVertex("B").toArray(), ["A", "C"]);
  assert.deepEqual(start.bfs("A"), ["A"]);
  assertError(connected.addEdge("A", "C", -1));
  assert.deepEqual(Graph.from(["x", "y"], false).addEdge("x", "y").getOrThrow().dfs("y"), ["y", "x"]);
});

test("priority queue chains and iteration preserve the source heap", () => {
  const start = PriorityQueue.make((a: number, b: number) => a - b, 3, 2);
  const next = start.insert(1).insert(4);
  const [value, rest] = next.pop()!;
  assert.equal(value, 1);
  assert.deepEqual([...rest], [2, 3, 4]);
  assert.equal(start.peek(), 2);
  assert.deepEqual(next.toArray(), [1, 2, 3, 4]);
});
