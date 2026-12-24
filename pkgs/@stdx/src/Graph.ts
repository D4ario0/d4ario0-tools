/**
 * Build immutable weighted graphs for routes and dependencies. Traverse by hop count
 * with `bfs`, find the cheapest route with `shortestPath` or order tasks with `topologicalSort`.
 *
 * Graphs are directed by default. For two-way edges, pass `false` to {@link empty} or {@link from}.
 * Object vertices match by identity. Adding an edge creates missing vertices.
 * Inspect `GraphError.code` when an update, route or dependency ordering fails.
 *
 * @example
 * ```ts
 * import * as Graph from "@d4ario0/stdx/graph";
 *
 * const routes = Graph.empty<string>(false)
 *   .addEdge("Port", "Park", 9)
 *   .flatMap(g => g.addEdge("Port", "Market", 2))
 *   .flatMap(g => g.addEdge("Market", "Park", 3))
 *   .getOrThrow();
 *
 * // Both destinations are one hop away. The cheaper route takes two hops.
 * routes.bfs("Port"); // ["Port", "Park", "Market"]
 * routes.shortestPath("Port", "Park").getOrThrow();
 * // { path: ["Port", "Market", "Park"], distance: 5 }
 * ```
 * @module
 */
import * as Maps from "./Map.ts";
import * as Num from "./Num.ts";
import { Result } from "./Result.ts";
import { TaggedError } from "./Data/TaggedErrors.ts";
import * as PriorityQueue from "./PriorityQueue.ts";

const adjacency = /* @__PURE__ */ Symbol("Graph.adjacency");
/**
 * An immutable graph. Create one with {@link of}, {@link from} or {@link empty}.
 *
 * Methods mirror the functions of the same name in `@d4ario0/stdx/graph`, so
 * `graph.addEdge("a", "b")` is `addEdge(graph, "a", "b")`. Because {@link addEdge} returns a `Result`, chain several
 * edges with `.flatMap`. Iterating a graph yields its vertices in insertion order.
 * @category types
 */
export class Graph<V> implements Iterable<V> {
  /** `false` for an undirected graph, where every edge goes both ways. */
  readonly directed: boolean;
  /** How many vertices the graph has. */
  readonly size: number;
  /** @hidden */
  readonly [adjacency]: ReadonlyMap<V, ReadonlyMap<V, number>>;
  private constructor(directed: boolean, map: ReadonlyMap<V, ReadonlyMap<V, number>>) {
    this[adjacency] = map;
    this.directed = directed;
    this.size = map.size;
    Object.freeze(this);
  }
  static [adjacency]<V>(directed: boolean, map: ReadonlyMap<V, ReadonlyMap<V, number>>) {
    return new Graph(directed, map);
  }
  /** Create a directed graph with the given vertices and no edges. See {@link of}. */
  static of<V = never>(...items: V[]): Graph<V> {
    return of(...items);
  }
  /**
   * Same as `Graph.of`.
   * @deprecated Use `Graph.of`.
   */
  static make<V = never>(...items: V[]): Graph<V> {
    return of(...items);
  }
  /** Create a graph with the vertices of an iterable and no edges. See {@link from}. */
  static from<V>(items: Iterable<V>, directed = true): Graph<V> {
    return from(items, directed);
  }
  /** Create a graph with no vertices. See {@link empty}. */
  static empty<V = never>(directed = true): Graph<V> {
    return empty(directed);
  }
  [Symbol.iterator]() {
    return vertices(this);
  }
  /** Iterate vertices in insertion order. See {@link vertices}. */
  vertices() {
    return vertices(this);
  }
  /** Iterate `[neighbor, weight]` pairs for a vertex's outgoing edges. See {@link neighbors}. */
  neighbors(vertex: V) {
    return neighbors(this, vertex);
  }
  /** Whether the vertex exists. See {@link hasVertex}. */
  hasVertex(vertex: V) {
    return hasVertex(this, vertex);
  }
  /** Return a graph that also contains the vertex, with no edges. See {@link addVertex}. */
  addVertex(vertex: V) {
    return addVertex(this, vertex);
  }
  /** Return a graph without the vertex and every edge touching it. See {@link removeVertex}. */
  removeVertex(vertex: V) {
    return removeVertex(this, vertex);
  }
  /** Add or reweigh an edge, creating missing endpoints. Fails for a negative or non-finite weight. See {@link addEdge}. */
  addEdge(from: V, to: V, weight = 1) {
    return addEdge(this, from, to, weight);
  }
  /** Return a graph without the edge. See {@link removeEdge}. */
  removeEdge(from: V, to: V) {
    return removeEdge(this, from, to);
  }
  /** Vertices reachable from `start`, fewest hops first. See {@link bfs}. */
  bfs(start: V) {
    return bfs(this, start);
  }
  /** Vertices reachable from `start`, following each branch to its end first. See {@link dfs}. */
  dfs(start: V) {
    return dfs(this, start);
  }
  /** The cheapest path between two vertices and its total weight. See {@link shortestPath}. */
  shortestPath(start: V, end: V) {
    return shortestPath(this, start, end);
  }
  /** An order where every vertex comes before the vertices it points to. See {@link topologicalSort}. */
  topologicalSort() {
    return topologicalSort(this);
  }
  /** All vertices in insertion order, as a new array. */
  toArray() {
    return Array.from(this);
  }
}
/**
 * Why a graph operation failed. Branch on `code`:
 *
 * | `code` | Returned by | Meaning |
 * |---|---|---|
 * | `"InvalidWeight"` | {@link addEdge} | The weight is negative, `NaN` or infinite |
 * | `"MissingVertex"` | {@link shortestPath} | The start or end vertex is not in the graph |
 * | `"Unreachable"` | {@link shortestPath} | No path leads from start to end |
 * | `"DistanceOverflow"` | {@link shortestPath} | Every route to the destination overflows the finite number range |
 * | `"Cycle"` | {@link topologicalSort} | Some vertices depend on each other in a loop |
 * | `"Undirected"` | {@link topologicalSort} | The graph is undirected, so it has no dependency order |
 * @category errors
 */
export class GraphError
  extends /* @__PURE__ */ TaggedError("Graph.GraphError")<{
    code:
      | "InvalidWeight"
      | "MissingVertex"
      | "Unreachable"
      | "Cycle"
      | "Undirected"
      | "DistanceOverflow";
    message: string;
  }> {}

const create = /* @__PURE__ */ (() => Graph[adjacency])();
/**
 * Create a graph with no edges, keeping each vertex once in first-seen order.
 *
 * @param directed - Defaults to `true`. Pass `false` for an undirected graph.
 *
 * @example
 * ```ts
 * const people = Graph.from(["ana", "bo", "cy"], false);
 * people.size;     // 3
 * people.directed; // false
 * ```
 * @category construction
 */
export function from<V>(items: Iterable<V>, directed = true): Graph<V> {
  const map = new Map<V, ReadonlyMap<V, number>>();
  for (const item of items) map.set(item, new Map());
  return create(directed, map);
}
/**
 * Same as {@link from}.
 * @deprecated Use {@link from}.
 * @category construction
 */
export const fromIterable = from;
/**
 * Create a directed graph with the given vertices and no edges.
 *
 * @example
 * ```ts
 * const tasks = Graph.of("install", "build", "test")
 *   .addEdge("install", "build")
 *   .flatMap(g => g.addEdge("build", "test"))
 *   .getOrThrow();
 * tasks.topologicalSort().getOrThrow(); // ["install", "build", "test"]
 * ```
 * @category construction
 */
export const of = <V = never>(...items: V[]) => from(items);
/**
 * Create a graph with no vertices. It is directed unless you pass `false`. Give the vertex type,
 * since there are no vertices to infer it from.
 *
 * @example
 * ```ts
 * const friends = Graph.empty<string>(false).addEdge("ana", "bo").getOrThrow();
 * friends.toArray(); // ["ana", "bo"]
 * ```
 * @category construction
 */
export const empty = <V = never>(directed = true): Graph<V> => create(directed, new Map());
/**
 * Number of vertices, the same as `graph.size`.
 * @category inspection
 */
export const size = <V>(graph: Graph<V>): number => graph.size;
/**
 * Whether the vertex is in the graph. Objects match by identity.
 * @category inspection
 */
export const hasVertex = <V>(graph: Graph<V>, vertex: V): boolean => graph[adjacency].has(vertex);
/**
 * Iterate vertices in insertion order. Iterating the graph itself does the same.
 * @category inspection
 */
export const vertices = <V>(graph: Graph<V>): IterableIterator<V> => graph[adjacency].keys();
/**
 * Iterate `[neighbor, weight]` pairs for the vertex's outgoing edges, in the order the edges were
 * added. In an undirected graph that is every edge touching the vertex. A missing vertex has no
 * neighbors.
 *
 * @example
 * ```ts
 * const g = Graph.of("a").addEdge("a", "b", 2).flatMap(g => g.addEdge("a", "c", 5)).getOrThrow();
 * Array.from(g.neighbors("a")); // [["b", 2], ["c", 5]]
 * Array.from(g.neighbors("b")); // []: the graph is directed
 * ```
 * @category inspection
 */
export const neighbors = <V>(graph: Graph<V>, vertex: V): IterableIterator<[V, number]> =>
  (graph[adjacency].get(vertex) ?? new Map<V, number>()).entries();
/**
 * Return a graph that also contains the vertex, with no edges. An existing vertex is left as it
 * is, and the same graph is returned. You rarely need this, because {@link addEdge} adds missing
 * endpoints.
 * @category updates
 */
export function addVertex<V>(graph: Graph<V>, vertex: V): Graph<V> {
  if (hasVertex(graph, vertex)) return graph;
  return create(graph.directed, Maps.set(graph[adjacency], vertex, Maps.empty<V, number>()));
}
/**
 * Add an edge from `from` to `to`, or change its weight if it exists. Missing endpoints are added
 * as vertices. In an undirected graph the edge goes both ways.
 *
 * @param weight - The edge's cost, used by {@link shortestPath}. A finite number of 0 or more;
 *   defaults to 1.
 * @returns The updated graph, or `GraphError` with code `InvalidWeight` for a negative or non-finite weight.
 * @example
 * ```ts
 * const g = Graph.of("a").addEdge("a", "b", 4).getOrThrow();
 * Array.from(g.neighbors("a")); // [["b", 4]]
 * g.addEdge("a", "b", -1).ok; // false: InvalidWeight
 * ```
 * @category updates
 */
export function addEdge<V>(
  graph: Graph<V>,
  from: V,
  to: V,
  weight = 1,
): Result<Graph<V>, GraphError> {
  if (!Num.isFinite(weight) || weight < 0)
    return Result.error(
      new GraphError({ code: "InvalidWeight", message: "Weight must be finite and nonnegative" }),
    );
  const map = new Map(graph[adjacency]);
  const connect = (a: V, b: V) => {
    const edges = map.get(a);
    map.set(a, edges ? Maps.set(edges, b, weight) : Maps.of([b, weight]));
  };
  connect(from, to);
  if (!graph.directed) connect(to, from);
  else if (!map.has(to)) map.set(to, Maps.empty<V, number>());
  return Result.ok(create(graph.directed, map));
}
/**
 * Return a graph without the edge from `from` to `to`. In an undirected graph the edge is removed
 * in both directions. Both vertices stay. A missing edge returns the same graph.
 * @category updates
 */
export function removeEdge<V>(graph: Graph<V>, from: V, to: V): Graph<V> {
  if (!graph[adjacency].get(from)?.has(to)) return graph;
  const map = new Map(graph[adjacency]);
  map.set(from, Maps.remove(map.get(from)!, to));
  if (!graph.directed) map.set(to, Maps.remove(map.get(to)!, from));
  return create(graph.directed, map);
}
/**
 * Return a graph without the vertex and every edge to or from it. A missing vertex returns the
 * same graph.
 *
 * @example
 * ```ts
 * const g = Graph.of("a").addEdge("a", "b").flatMap(g => g.addEdge("a", "c")).getOrThrow();
 * const smaller = g.removeVertex("b");
 * Array.from(smaller.neighbors("a")); // [["c", 1]]
 * ```
 * @category updates
 */
export function removeVertex<V>(graph: Graph<V>, vertex: V): Graph<V> {
  if (!hasVertex(graph, vertex)) return graph;
  const map = new Map(graph[adjacency]);
  map.delete(vertex);
  for (const [v, edges] of map) {
    if (edges.has(vertex)) map.set(v, Maps.remove(edges, vertex));
  }
  return create(graph.directed, map);
}
/**
 * Visit each reachable vertex once, starting at `start` and moving outward one hop
 * at a time. Breadth-first search ignores weights. It visits each vertex’s neighbors
 * in edge insertion order. A missing `start` returns an empty array.
 *
 * @example
 * ```ts
 * const g = Graph.of("a")
 *   .addEdge("a", "b").flatMap(g => g.addEdge("a", "c")).flatMap(g => g.addEdge("b", "d"))
 *   .getOrThrow();
 * g.bfs("a"); // ["a", "b", "c", "d"]
 * g.bfs("c"); // ["c"]: nothing leaves c
 * ```
 * @category traversal
 */
export function bfs<V>(graph: Graph<V>, start: V): V[] {
  if (!hasVertex(graph, start)) return [];
  const result = [start],
    seen = new Set(result);
  for (let i = 0; i < result.length; i++)
    for (const [v] of neighbors(graph, result[i])) {
      if (!seen.has(v!)) {
        seen.add(v!);
        result.push(v!);
      }
    }
  return result;
}
/**
 * List every vertex reachable from `start`, following each branch as deep as it goes before
 * trying the next (depth-first, preorder). Neighbors are tried in the order their edges were
 * added. A missing `start` returns an empty array.
 *
 * @example
 * ```ts
 * const g = Graph.of("a")
 *   .addEdge("a", "b").flatMap(g => g.addEdge("a", "c")).flatMap(g => g.addEdge("b", "d"))
 *   .getOrThrow();
 * g.dfs("a"); // ["a", "b", "d", "c"]
 * ```
 * @category traversal
 */
export function dfs<V>(graph: Graph<V>, start: V): V[] {
  if (!hasVertex(graph, start)) return [];
  const result: V[] = [],
    seen = new Set<V>(),
    stack = [start];
  while (stack.length) {
    const v = stack.pop()!;
    if (seen.has(v)) continue;
    seen.add(v);
    result.push(v);
    const adjacent = Array.from(neighbors(graph, v));
    for (let i = adjacent.length - 1; i >= 0; i--)
      if (!seen.has(adjacent[i]![0])) stack.push(adjacent[i]![0]);
  }
  return result;
}
/**
 * Find the path from `start` to `end` with the smallest total weight, using Dijkstra's algorithm.
 * The path includes both endpoints. A path from an existing vertex to itself has distance 0. When
 * several paths tie, one of them is returned.
 *
 * @returns `{ path, distance }` on success. `GraphError.code` is `MissingVertex` for an absent
 *   endpoint, `Unreachable` for no route or `DistanceOverflow` for a non-finite distance.
 * @example
 * ```ts
 * const g = Graph.of("a")
 *   .addEdge("a", "b", 1).flatMap(g => g.addEdge("b", "c", 1)).flatMap(g => g.addEdge("a", "c", 5))
 *   .getOrThrow();
 * g.shortestPath("a", "c").getOrThrow();    // { path: ["a", "b", "c"], distance: 2 }
 * const path = g.shortestPath("c", "a");
 * if (!path.ok) console.log(path.error.code); // "Unreachable": edges point one way
 * ```
 * @category paths
 */
export function shortestPath<V>(
  graph: Graph<V>,
  start: V,
  end: V,
): Result<{ path: V[]; distance: number }, GraphError> {
  if (!hasVertex(graph, start) || !hasVertex(graph, end))
    return Result.error(
      new GraphError({ code: "MissingVertex", message: "Both vertices must exist" }),
    );
  const distance = new Map<V, number>([[start, 0]]),
    previous = new Map<V, V>();
  let queue = PriorityQueue.insert(
    PriorityQueue.empty<{ vertex: V; distance: number }>((a, b) =>
      Num.compare(a.distance, b.distance),
    ),
    { vertex: start, distance: 0 },
  );
  while (!PriorityQueue.isEmpty(queue)) {
    const [current, rest] = PriorityQueue.pop(queue)!;
    queue = rest;
    if (current.distance !== distance.get(current.vertex)) continue;
    if (Object.is(current.vertex, end) || current.vertex === end) {
      if (!Num.isFinite(current.distance))
        return Result.error(
          new GraphError({ code: "DistanceOverflow", message: "Path distance overflowed" }),
        );
      const path = [end];
      while (previous.has(path[path.length - 1]!)) path.push(previous.get(path[path.length - 1]!)!);
      path.reverse();
      return Result.ok({ path, distance: current.distance });
    }
    for (const [v, weight] of neighbors(graph, current.vertex)) {
      const d = current.distance + weight;
      if (!distance.has(v) || d < distance.get(v)!) {
        distance.set(v, d);
        previous.set(v, current.vertex);
        queue = PriorityQueue.insert(queue, { vertex: v, distance: d });
      }
    }
  }
  return Result.error(new GraphError({ code: "Unreachable", message: "No path exists" }));
}
/**
 * Order tasks so each prerequisite comes before the tasks that depend on it.
 * If a build requires installation, add the edge `install → build`.
 * Vertices with no incoming edges enter the queue in insertion order. As each
 * vertex is processed, neighbors whose last prerequisite has been met join the
 * back of the queue in edge insertion order.
 *
 * @returns Every vertex in order, or `GraphError` with code `"Cycle"` when some vertices depend on
 *   each other, or `"Undirected"` for an undirected graph.
 * @example
 * ```ts
 * const steps = Graph.of("migrate", "seed", "serve")
 *   .addEdge("migrate", "seed").flatMap(g => g.addEdge("seed", "serve"))
 *   .getOrThrow();
 * steps.topologicalSort().getOrThrow(); // ["migrate", "seed", "serve"]
 * const looped = steps.addEdge("serve", "migrate").getOrThrow();
 * const order = looped.topologicalSort();
 * if (!order.ok) console.log(order.error.code); // "Cycle"
 * ```
 * @category ordering
 */
export function topologicalSort<V>(graph: Graph<V>): Result<V[], GraphError> {
  if (!graph.directed)
    return Result.error(
      new GraphError({
        code: "Undirected",
        message: "Topological sorting requires a directed graph",
      }),
    );
  const degree = new Map<V, number>();
  for (const v of vertices(graph)) degree.set(v, 0);
  for (const v of vertices(graph))
    for (const [next] of neighbors(graph, v)) degree.set(next, degree.get(next)! + 1);
  const result = Array.from(degree, ([v, n]) => (n === 0 ? [v] : [])).flat();
  for (let i = 0; i < result.length; i++)
    for (const [next] of neighbors(graph, result[i])) {
      const n = degree.get(next!)! - 1;
      degree.set(next!, n);
      if (n === 0) result.push(next!);
    }
  return result.length === graph.size
    ? Result.ok(result)
    : Result.error(new GraphError({ code: "Cycle", message: "Graph contains a cycle" }));
}

/**
 * Same as {@link of}.
 * @deprecated Use {@link of}.
 * @category construction
 */
export const make = of;
