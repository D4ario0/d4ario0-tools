/**
 * Insert, inspect and remove items from an immutable priority queue. Items with
 * equal priority come out in insertion order.
 *
 * The comparator follows the same convention as `Array.sort`. A negative result
 * puts the first argument ahead of the second.
 *
 * For finite numbers, use `(a, b) => a - b` for smallest first or `(a, b) => b - a`
 * for largest first. If the comparator throws or returns `NaN`, the operation
 * raises a `Panic`. Keep the fields used for comparison unchanged while an item
 * is in the queue.
 *
 * Keep the queue returned by {@link insert} or the second
 * element of the pair returned by {@link pop} to continue with the updated queue.
 *
 * | Task | Operation | Time |
 * |---|---|---|
 * | Start an empty queue | {@link empty} | O(1) |
 * | Build from values or an iterable | {@link of}, {@link from} | O(n log n) |
 * | Check the next item or count | {@link peek}, `size`, {@link isEmpty} | O(1) |
 * | Add or remove one item | {@link insert}, {@link pop} | O(log n) |
 * | Read all items in priority order | `for...of`, {@link toArray} | O(n log n) |
 *
 * @example
 * ```ts
 * import * as PriorityQueue from "@d4ario0/stdx/priority-queue";
 *
 * type Job = { name: string; priority: number };
 * const jobs = PriorityQueue.of<Job>(
 *   (a, b) => b.priority - a.priority,
 *   { name: "archive", priority: 1 },
 *   { name: "build", priority: 2 },
 * );
 * const updated = jobs.insert({ name: "test", priority: 2 });
 * const [next, rest] = updated.pop()!;
 * next.name; // "build" arrived before "test" at the same priority
 * rest.toArray().map(job => job.name); // ["test", "archive"]
 * jobs.size; // 2
 * updated.size; // 3
 * ```
 * @module
 */
import { flow } from "./Function.ts";
import * as Num from "./Num.ts";

interface Item<T> {
  readonly value: T;
  readonly order: number;
}
interface Node<T> {
  readonly item: Item<T>;
  readonly left?: Node<T>;
  readonly right?: Node<T>;
  readonly rank: number;
}
const heap = /* @__PURE__ */ Symbol("PriorityQueue.heap");
const comparator = /* @__PURE__ */ Symbol("PriorityQueue.comparator");
const next = /* @__PURE__ */ Symbol("PriorityQueue.next");
/**
 * An immutable priority queue. Create one with {@link of}, {@link from} or {@link empty}.
 *
 * Methods mirror the functions of the same name in `@d4ario0/stdx/priority-queue`, so
 * `queue.insert(x)` is `insert(queue, x)`. Iterating yields the values in removal order, without
 * changing the queue. Internally it is a leftist heap that shares structure between versions.
 * @category types
 */
export class PriorityQueue<T> implements Iterable<T> {
  /** @hidden */
  readonly [heap]: Node<T> | undefined;
  /** @hidden */
  readonly [comparator]: (a: T, b: T) => number;
  /** @hidden */
  readonly [next]: number;
  /** Number of items, including ties. */
  readonly size: number;
  private constructor(
    root: Node<T> | undefined,
    compare: (a: T, b: T) => number,
    order: number,
    size: number,
  ) {
    this[heap] = root;
    this[comparator] = compare;
    this[next] = order;
    this.size = size;
    Object.freeze(this);
  }
  static [heap]<T>(root: Node<T> | undefined, compare: (a: T, b: T) => number, order: number, size: number) {
    return new PriorityQueue(root, compare, order, size);
  }
  /** Create a queue from a comparator and any number of starting values. See {@link of}. */
  static of<T>(compare: (a: T, b: T) => number, ...items: NoInfer<T>[]): PriorityQueue<T> {
    return of(compare, ...items);
  }
  /**
   * Same as `PriorityQueue.of`.
   * @deprecated Use `PriorityQueue.of`.
   */
  static make<T>(compare: (a: T, b: T) => number, ...items: NoInfer<T>[]): PriorityQueue<T> {
    return of(compare, ...items);
  }
  /** Create a queue from any iterable. See {@link from}. */
  static from<T>(items: Iterable<T>, compare: (a: T, b: T) => number): PriorityQueue<T> {
    return from(items, compare);
  }
  /** Create an empty queue ordered by `compare`. See {@link empty}. */
  static empty<T>(compare: (a: T, b: T) => number): PriorityQueue<T> {
    return empty(compare);
  }
  *[Symbol.iterator](): IterableIterator<T> {
    let queue: PriorityQueue<T> = this;
    for (let item = pop(queue); item; item = pop(queue)) {
      yield item[0];
      queue = item[1];
    }
  }
  /** Return a new queue that also contains `value`. See {@link insert}. */
  insert(value: T) {
    return insert(this, value);
  }
  /** Whether the queue has no values. */
  isEmpty() {
    return isEmpty(this);
  }
  /** The value that would be removed next, or `undefined` when empty. See {@link peek}. */
  peek() {
    return peek(this);
  }
  /** `[first value, queue without it]`, or `undefined` when empty. See {@link pop}. */
  pop() {
    return pop(this);
  }
  /** All values in removal order, as a new array. See {@link toArray}. */
  toArray() {
    return toArray(this);
  }
}
const create = /* @__PURE__ */ (() => PriorityQueue[heap])();

// Only copy the right spine. Keeping the lower-rank child on the right
// bounds that spine logarithmically even when priorities arrive in order.
function merge<T>(q: PriorityQueue<T>, a?: Node<T>, b?: Node<T>): Node<T> | undefined {
  if (!a || !b) return a ?? b;
  if (compare(q, a.item, b.item) > 0) [a, b] = [b, a];
  let left = a.left;
  let right = merge(q, a.right, b);
  if ((left?.rank ?? 0) < (right?.rank ?? 0)) [left, right] = [right, left];
  return { item: a.item, left, right, rank: 1 + (right?.rank ?? 0) };
}

function compare<T>(q: PriorityQueue<T>, a: Item<T>, b: Item<T>): number {
  return q[comparator](a.value, b.value) || Num.compare(a.order, b.order);
}

/**
 * Create an empty queue that orders values with `compare`. The value that `compare` sorts first
 * comes out first.
 *
 * @example
 * ```ts
 * const deadlines = PriorityQueue.empty<Date>((a, b) => a.getTime() - b.getTime());
 * deadlines.isEmpty(); // true
 * ```
 * @category construction
 */
export function empty<T>(compare: (a: T, b: T) => number): PriorityQueue<T> {
  const checked = flow(compare, (order) => {
    if (Num.isNaN(order)) throw new Error("Comparator returned NaN");
    return order;
  });
  return create(undefined, checked, 0, 0);
}
/**
 * Create a queue from any iterable. Values that compare equal keep the iterable's order.
 *
 * @example
 * ```ts
 * const largestFirst = PriorityQueue.from([3, 9, 1], (a, b) => b - a);
 * largestFirst.peek(); // 9
 * ```
 * @category construction
 */
export function from<T>(items: Iterable<T>, compare: (a: T, b: T) => number): PriorityQueue<T> {
  let q = empty(compare);
  for (const item of items) q = insert(q, item);
  return q;
}
/**
 * Number of values in the queue, the same as `queue.size`.
 * @category inspection
 */
export const size = <T>(q: PriorityQueue<T>): number => q.size;
/**
 * Whether the queue has no values.
 * @category inspection
 */
export const isEmpty = <T>(q: PriorityQueue<T>): boolean => q.size === 0;
/**
 * The value that {@link pop} would remove next, without removing it. Returns `undefined` for an
 * empty queue. If values can include `undefined`, use {@link isEmpty} to distinguish
 * an empty queue from a queued `undefined`.
 *
 * @example
 * ```ts
 * PriorityQueue.of((a: number, b: number) => a - b, 5, 2, 8).peek(); // 2
 * ```
 * @category inspection
 */
export const peek = <T>(q: PriorityQueue<T>): T | undefined => q[heap]?.item.value;
/**
 * Return a new queue that also contains `value`. The original queue is unchanged.
 * Takes O(log n) time.
 *
 * @example
 * ```ts
 * const empty = PriorityQueue.empty<number>((a, b) => a - b);
 * const one = empty.insert(3);
 * [empty.size, one.size]; // [0, 1]
 * ```
 * @category updates
 */
export function insert<T>(q: PriorityQueue<T>, value: T): PriorityQueue<T> {
  const node = { item: { value, order: q[next] }, rank: 1 };
  return create(merge(q, q[heap], node), q[comparator], q[next] + 1, q.size + 1);
}

/**
 * Take the first value out. Returns a pair of the value and a new queue without it, or
 * `undefined` for an empty queue. The original queue is unchanged. Takes O(log n) time.
 *
 * @example
 * ```ts
 * let queue = PriorityQueue.of((a: number, b: number) => a - b, 3, 1, 2);
 * const taken: number[] = [];
 * for (let next = queue.pop(); next; next = queue.pop()) {
 *   taken.push(next[0]);
 *   queue = next[1];
 * }
 * taken; // [1, 2, 3]
 * ```
 * @category updates
 */
export function pop<T>(q: PriorityQueue<T>): [T, PriorityQueue<T>] | undefined {
  const root = q[heap];
  if (!root) return undefined;
  const rest = merge(q, root.left, root.right);
  return [root.item.value, create(rest, q[comparator], q[next], q.size - 1)];
}

/**
 * List every value in removal order, as a new array. The queue is unchanged. Takes
 * O(n log n) time.
 * @category conversion
 */
export function toArray<T>(q: PriorityQueue<T>): T[] {
  return Array.from(q);
}

/**
 * Same as {@link from}.
 * @deprecated Use {@link from}.
 * @category construction
 */
export const fromIterable = from;
/**
 * Create a queue from a comparator and any number of starting values.
 *
 * @example
 * ```ts
 * const queue = PriorityQueue.of<string>((a, b) => a.localeCompare(b), "pear", "fig");
 * queue.toArray(); // ["fig", "pear"]
 * ```
 * @category construction
 */
export const of = <T>(compare: (a: T, b: T) => number, ...items: NoInfer<T>[]) =>
  from(items, compare);

/**
 * Same as {@link of}.
 * @deprecated Use {@link of}.
 * @category construction
 */
export const make = of;
