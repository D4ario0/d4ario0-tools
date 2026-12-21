import { assertError } from "@d4ario0/stdx/Testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import * as G from "@d4ario0/stdx/Graph";

test("fromIterable keeps vertices in first-seen order without adding edges", () => {
  const graph = G.fromIterable(["b", "a", "b"].values());
  assert.deepEqual([...graph], ["b", "a"]);
  assert.deepEqual([...graph.neighbors("b")], []);
  assert.equal(graph.directed, true);
  assert.equal(G.fromIterable([], false).directed, false);
  assert.equal(G.from, G.fromIterable);
});

test("weighted directed graphs traverse and find shortest paths", () => {
  let g = G.empty<string>();
  for (const [a, b, w] of [
    ["a", "b", 5],
    ["a", "c", 1],
    ["c", "b", 1],
    ["b", "d", 2],
    ["c", "d", 9],
  ] as const)
    g = G.addEdge(g, a, b, w).getOrThrow();
  assert.deepEqual(G.bfs(g, "a"), ["a", "b", "c", "d"]);
  assert.deepEqual(G.dfs(g, "a"), ["a", "b", "d", "c"]);
  assert.deepEqual(G.shortestPath(g, "a", "d").getOrThrow(), { path: ["a", "c", "b", "d"], distance: 4 });
  assertError(G.shortestPath(g, "d", "a"));
  assertError(G.shortestPath(g, "missing", "a"));
  assertError(G.addEdge(g, "a", "b", -1));
  assertError(G.addEdge(g, "a", "b", Infinity));
  assert.deepEqual(G.topologicalSort(g).getOrThrow(), ["a", "c", "b", "d"]);
  assertError(G.topologicalSort(G.addEdge(g, "d", "a").getOrThrow()));
});

test("undirected edges, self loops and immutable removal", () => {
  let g = G.addEdge(G.empty<string>(false), "a", "b", 2).getOrThrow();
  g = G.addEdge(g, "a", "a", 0).getOrThrow();
  assert.deepEqual([...G.neighbors(g, "b")], [["a", 2]]);
  assert.deepEqual(G.shortestPath(g, "b", "a").getOrThrow(), { path: ["b", "a"], distance: 2 });
  assertError(G.topologicalSort(g));
  const removed = G.removeVertex(g, "a");
  assert.deepEqual([...G.neighbors(removed, "b")], []);
  assert.deepEqual([...G.neighbors(g, "b")], [["a", 2]]);
  assert.deepEqual([...G.neighbors(G.removeEdge(g, "a", "a"), "a")], [["b", 2]]);
  assert.deepEqual(G.bfs(g, "missing"), []);
});

test("overflow only fails when every route to the destination overflows", () => {
  let g = G.addEdge(G.empty<string>(), "s", "x", Number.MAX_VALUE).getOrThrow();
  g = G.addEdge(g, "x", "overflow", Number.MAX_VALUE).getOrThrow();
  g = G.addEdge(g, "s", "safe", Number.MAX_VALUE).getOrThrow();
  assert.deepEqual(G.shortestPath(g, "s", "safe").getOrThrow(), {
    path: ["s", "safe"],
    distance: Number.MAX_VALUE,
  });
  const result = G.shortestPath(g, "s", "overflow");
  assertError(result);
  assert.equal(result.error.code, "DistanceOverflow");
  g = G.addEdge(g, "s", "overflow", 3).getOrThrow();
  assert.equal(G.shortestPath(g, "s", "overflow").getOrThrow().distance, 3);
});

test("shortest paths agree with Floyd-Warshall for all pairs, including disconnected vertices", () => {
  const n = 12;
  let graph = G.empty<number>();
  const distances = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 0 : Infinity)),
  );
  for (let i = 0; i < n; i++) {
    graph = G.addVertex(graph, i);
    for (let j = 0; j < n - 1; j++) {
      if (i !== j && (i * 23 + j * 13) % 9 < 3) {
        const weight = (i * 7 + j) % 5;
        graph = G.addEdge(graph, i, j, weight).getOrThrow();
        distances[i]![j] = weight;
      }
    }
  }
  for (let k = 0; k < n; k++) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        distances[i]![j] = Math.min(distances[i]![j]!, distances[i]![k]! + distances[k]![j]!);
      }
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const route = G.shortestPath(graph, i, j);
      if (!route.ok) {
        assert.equal(route.error.code, "Unreachable");
        assert.equal(distances[i]![j], Infinity);
      } else {
        const { path, distance } = route.value;
        assert.equal(distance, distances[i]![j]);
        assert.equal(path[0], i);
        assert.equal(path.at(-1), j);
        let weight = 0;
        for (let p = 1; p < path.length; p++) {
          weight += new Map(G.neighbors(graph, path[p - 1])).get(path[p])!;
        }
        assert.equal(weight, distance);
      }
    }
  }
});
