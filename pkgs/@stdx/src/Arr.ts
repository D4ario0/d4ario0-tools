/**
 * Filter, partition, group, sort and batch dense arrays without mutating them.
 * Use standalone functions for plain arrays or start a chain with `make` or `from`.
 *
 * For callbacks returning a `Result`, `filterMap` drops errors, `partitionMap`
 * collects them and `traverse` stops at the first one. A thrown callback error
 * becomes a `Panic`, not a failed `Result`.
 *
 * @example
 * ```ts
 * import { Arr } from "@d4ario0/stdx";
 *
 * const teams = ["core", "web", "core"];
 * Arr.countBy(teams, team => team); // { core: 2, web: 1 }
 * ```
 *
 * @module
 */
import { guard } from "./_internal/guard.ts";
import * as iter from "./_internal/iter.ts";
export { InvalidChunkSize } from "./_internal/chunk.ts";
import { chunkValues } from "./Stream/Iter.ts";
import { Result } from "./Result.ts";

type NonEmpty<T> = [T, ...T[]];
type Prefix<T, N extends number, P extends T[] = []> =
  number extends N ? readonly T[] :
  P["length"] extends N | 64 ? readonly [...P, ...T[]] : Prefix<T, N, [...P, T]>;

/**
 * Narrow a dense array to one with a first item.
 *
 * @returns `true` when `v` has at least one item; narrows the type to a non-empty tuple.
 * @example
 * ```ts
 * Arr.isNonEmpty([]); // false
 * Arr.isNonEmpty([1]); // true
 * ```
 * @category guards
 */
export const isNonEmpty = <T>(v: readonly T[]): v is readonly [T, ...T[]] => v.length > 0;

/**
 * Check a minimum length. Literal minima narrow up to 64 positions to bound compiler work.
 *
 * @param minimum - A safe, non-negative integer.
 * @returns `true` when `v.length >= minimum`.
 * Invalid minima return false.
 * @example
 * ```ts
 * Arr.hasAtLeast([1, 2], 2); // true
 * Arr.hasAtLeast([1], 2); // false
 * Arr.hasAtLeast([1], -1); // false
 * ```
 * @category guards
 */
export function hasAtLeast<T, N extends number>(v: readonly T[], minimum: number extends N ? never : N): v is Prefix<T, N>;
export function hasAtLeast(v: readonly unknown[], minimum: number): boolean;
export function hasAtLeast(v: readonly unknown[], minimum: number): boolean {
  return Number.isSafeInteger(minimum) && minimum >= 0 && v.length >= minimum;
}

/**
 * Return the sole item, or `undefined` for zero or multiple items.
 *
 * @returns The only item, or `undefined` when the length is not exactly one.
 * @example
 * ```ts
 * Arr.only(["a"]); // "a"
 * Arr.only([]); // undefined
 * Arr.only(["a", "b"]); // undefined
 * ```
 * @category inspection
 */
export const only = <T>(v: readonly T[]): T | undefined => v.length === 1 ? v[0] : undefined;

/**
 * Build an array by calling `f` once per index, from `0` up to (not including) `length`.
 *
 * @param length - How many items to produce. Negative or non-integer lengths yield `[]`, same as `Array.from({ length })`.
 * @param f - Produces the item for each index.
 * @returns The produced items, in index order.
 * @example
 * ```ts
 * Arr.range(3, i => i * i); // [0, 1, 4]
 * Arr.range(0, i => i); // []
 * ```
 * @category construction
 */
export const range = <T>(length: number, f: (index: number) => T): T[] =>
  Array.from({ length }, (_, i) => guard("Arr.range", () => f(i)));

type Selector<T, R> = (item: T, index: number) => R;

/**
 * Transform each item once, keeping only successful values in input order.
 * Use {@link partitionMap} to retain errors as well.
 * @example
 * ```ts
 * Arr.filterMap(["12", "oops", "0"], Num.parseInteger); // [12, 0]
 * ```
 * @category partition
 */
export const filterMap = <T, U, E>(v: readonly T[], f: Selector<T, Result<U, E>>): U[] =>
  Array.from(iter.filterMap("Arr.filterMap", v, f));

/**
 * Transform each item once and return `[values, errors]` in input order within each group.
 * @example
 * ```ts
 * const [quantities, errors] = Arr.partitionMap(["12", "oops", "0"], Num.parseInteger);
 * ```
 * @category partition
 */
export function partitionMap<T, U, E>(v: readonly T[], f: Selector<T, Result<U, E>>): [U[], E[]] {
  const values: U[] = [];
  const errors: E[] = [];
  v.forEach((item, i) => {
    const result = guard("Arr.partitionMap", () => f(item, i));
    if (!result.ok) errors.push(result.error);
    else values.push(result.value);
  });
  return [values, errors];
}

/**
 * Transform items in order, stopping at the first error.
 * Use {@link partitionMap} to process every item and retain all errors.
 * @returns The collected values (`[]` for empty input) or the first callback error.
 * @example
 * ```ts
 * Arr.traverse(["12", "0"], Num.parseInteger).getOrThrow(); // [12, 0]
 * ```
 * @category partition
 */
export function traverse<T, U, E>(v: readonly T[], f: Selector<T, Result<U, E>>): Result<U[], E> {
  const values: U[] = [];
  for (const [index, item] of v.entries()) {
    const result = guard("Arr.traverse", () => f(item, index));
    if (!result.ok) return result;
    values.push(result.value);
  }
  return Result.ok(values);
}

/**
 * Split an array in one pass into items that match and items that do not, preserving order.
 * A type guard narrows both outputs.
 *
 * @param test - Called with each item and its index. Must not throw.
 * @returns `[matches, rest]`.
 * @example
 * ```ts
 * Arr.partition([1, 2, 3, 4], n => n % 2 === 0); // [[2, 4], [1, 3]]
 * ```
 * @category partition
 */
export function partition<T, S extends T>(v: readonly T[], test: (item: T, index: number) => item is S): [S[], Exclude<T, S>[]];
export function partition<T>(v: readonly T[], test: Selector<T, boolean>): [T[], T[]];
export function partition<T>(v: readonly T[], test: Selector<T, boolean>): [T[], T[]] {
  const yes: T[] = [], no: T[] = [];
  v.forEach((item, i) => (guard("Arr.partition", () => test(item, i)) ? yes : no).push(item));
  return [yes, no];
}

/**
 * Keep the first item for each distinct key. Keys are compared with `Set` equality (SameValueZero).
 *
 * @param key - Derives the comparison key from each item and its index.
 * @returns A new array of the first item per key, in input order.
 * @example
 * ```ts
 * Arr.uniqueBy([{ id: 1, n: "a" }, { id: 1, n: "b" }], x => x.id); // [{ id: 1, n: "a" }]
 * ```
 * @category grouping
 */
export const uniqueBy = <T>(v: readonly T[], key: Selector<T, unknown>): T[] =>
  Array.from(iter.uniqueBy("Arr.uniqueBy", v, key));

/**
 * Index items by a property key. Later items replace earlier ones with the same key.
 *
 * @param key - Derives the index key from each item and its index.
 * @returns A plain object mapping each key to its last matching item.
 * @example
 * ```ts
 * Arr.indexBy([{ id: "a", v: 1 }, { id: "a", v: 2 }], x => x.id); // { a: { id: "a", v: 2 } }
 * ```
 * @category grouping
 */
export function indexBy<T, K extends PropertyKey>(
  v: readonly T[], key: Selector<T, K>,
): Partial<Record<K, T>> {
  function* entries() {
    for (const [i, item] of v.entries()) yield [guard("Arr.indexBy", () => key(item, i)), item] as const;
  }
  return Object.fromEntries(entries()) as Partial<Record<K, T>>;
}

/**
 * Count occurrences of each key. Keys that never occur are absent from the result.
 *
 * @param key - Derives the bucket key from each item and its index.
 * @returns A plain object mapping each observed key to its count.
 * @example
 * ```ts
 * Arr.countBy(["apple", "avocado", "banana"], s => s.charAt(0)); // { a: 2, b: 1 }
 * ```
 * @category grouping
 */
export const countBy = <T, K extends PropertyKey>(v: readonly T[], key: Selector<T, K>): Partial<Record<K, number>> => {
  const counts = Object.create(null) as Record<K, number>;
  v.forEach((item, i) => {
    const k = guard("Arr.countBy", () => key(item, i));
    counts[k] = (counts[k] ?? 0) + 1;
  });
  return { ...counts };
};

type Key<K> = K extends number ? `${K}` : K;
// Distribute over variants so each bucket contains only items whose keys can match.
type Matching<T, P extends keyof T, K> = T extends unknown
  ? K & Key<T[P]> extends never ? never : T
  : never;
type Groups<P extends PropertyKey, T extends Record<P, PropertyKey>> = {
  [K in Key<T[P]>]?: NonEmpty<Matching<T, P, K>>
};

/**
 * Group items by a required property. Each present group is non-empty, and its type keeps only
 * the union variants whose property matches that key.
 *
 * @param prop - The property whose value is the group key.
 * @returns A plain object of non-empty groups. Keys with no items are absent.
 * @example
 * ```ts
 * type Shape = { kind: "circle"; r: number } | { kind: "square"; side: number };
 * function circles(shapes: readonly Shape[]) {
 *   const groups = Arr.groupByProp<"kind", Shape>(shapes, "kind");
 *   return groups.circle; // NonEmpty<{ kind: "circle"; r: number }> | undefined
 * }
 * ```
 * @category grouping
 */
export function groupByProp<P extends PropertyKey, T extends Record<P, PropertyKey>>(
  v: readonly T[], prop: P,
): Groups<P, T> {
  return { ...Object.groupBy(v, item => item[prop]) } as Groups<P, T>;
}

type Comparable = string | number | bigint | boolean | Date;
type By<T> = (item: T) => Comparable;
type Rule<T> = By<T> | readonly [By<T>, "asc" | "desc"];

function compare<T>(a: T, b: T, rules: readonly Rule<T>[]) {
  for (const rule of rules) {
    const [by, direction] = typeof rule === "function" ? [rule, "asc"] as const : rule;
    const x = by(a), y = by(b);
    const order = x < y ? -1 : x > y ? 1 : 0;
    if (order) return direction === "desc" ? -order : order;
  }
  return 0;
}

/**
 * Sort a copy by successive keys, preserving the order of ties. Each rule is either a selector
 * (ascending) or a `[selector, "asc" | "desc"]` pair. Later rules break ties left by earlier ones.
 *
 * Keys are compared with `<` and `>`, so mixing types in one key is not meaningful.
 *
 * @param rules - One or more sort rules, applied in order.
 * @example
 * ```ts
 * const people = [{ team: "A", age: 32 }, { team: "A", age: 45 }];
 * Arr.sortBy(people, p => p.team, [p => p.age, "desc"]);
 * // Ascending by team; within each team, oldest first.
 * ```
 * @category sorting
 */
export const sortBy = <T>(v: readonly T[], ...rules: NonEmpty<Rule<T>>): T[] =>
  v.toSorted((a, b) => guard("Arr.sortBy", () => compare(a, b, rules)));

/**
 * Find the first item in {@link sortBy} order without sorting the whole array. A single pass.
 * Ties keep the earlier item.
 *
 * @param rules - One or more sort rules, as for {@link sortBy}.
 * @returns The minimum item by the rules, or `undefined` for an empty array.
 * @example
 * ```ts
 * const people = [{ team: "A", age: 32 }, { team: "A", age: 45 }];
 * Arr.firstBy(people, [p => p.age, "desc"]); // oldest person
 * ```
 * @category sorting
 */
export const firstBy = <T>(v: readonly T[], ...rules: NonEmpty<Rule<T>>): T | undefined => {
  if (!isNonEmpty(v)) return undefined;
  let best = v[0];
  for (let i = 1; i < v.length; i++) {
    if (guard("Arr.firstBy", () => compare(v[i]!, best, rules)) < 0) best = v[i]!;
  }
  return best;
};

/**
 * Split an array into consecutive batches of `n` items. The final batch may be shorter.
 *
 * @returns Consecutive batches, or `InvalidChunkSize` if `n` is not a positive safe integer.
 *   An empty input produces no batches for a valid size.
 * @example
 * ```ts
 * Arr.chunk([1, 2, 3, 4, 5], 2); // Ok([[1, 2], [3, 4], [5]])
 * Arr.chunk([], 2); // Ok([])
 * ```
 * @category chunking
 */
export const chunk = <T>(v: readonly T[], n: number) =>
  chunkValues(v, n).map(groups => Array.from(groups));

/**
 * Combine corresponding items with a function, up to the length of the shorter array.
 *
 * @param other - The second array.
 * @param f - Combines `a` and `b` at index `i`.
 * @returns The results, one per index in the shorter array.
 * @example
 * ```ts
 * Arr.zipWith([1, 2, 3], [10, 20], (a, b) => a + b); // [11, 22]
 * ```
 * @category zipping
 */
export function zipWith<T, U, R>(v: readonly T[], other: readonly U[], f: (a: T, b: U, i: number) => R): R[] {
  const left = Iterator.from(v).take(other.length);
  return Array.from(iter.zipWith("Arr.zipWith", left, other, f));
}

/**
 * Pair corresponding items up to the length of the shorter array. Extra items are dropped.
 *
 * @param other - The second array.
 * @returns Tuples `[a, b]`, one per index in the shorter array.
 * @example
 * ```ts
 * Arr.zip(["a", "b", "c"], [1, 2]); // [["a", 1], ["b", 2]]
 * ```
 * @category zipping
 */
export const zip = <T, U>(v: readonly T[], other: readonly U[]): [T, U][] =>
  zipWith(v, other, (a, b) => [a, b] as [T, U]);

/**
 * Split before the first item that matches. The matching item starts the second array.
 * Without a match, the first array holds everything and the second is empty.
 *
 * @param test - Called with each item and its index.
 * @returns `[before, fromMatch]`.
 * @example
 * ```ts
 * Arr.splitWhen(["a", "---", "b", "c"], s => s === "---"); // [["a"], ["---", "b", "c"]]
 * Arr.splitWhen([1, 2], n => n > 5); // [[1, 2], []]
 * ```
 * @category partition
 */
export function splitWhen<T>(v: readonly T[], test: Selector<T, boolean>): [T[], T[]] {
  const i = v.findIndex((item, index) => guard("Arr.splitWhen", () => test(item, index)));
  return i < 0 ? [v.slice(), []] : [v.slice(0, i), v.slice(i)];
}

/**
 * An immutable snapshot of a dense sequence. Transformations return a new
 * sequence and toArray returns a mutable copy.
 *
 * @example
 * ```ts
 * Arr.make("Ada", "Lin", "Ada").map(name => name.toUpperCase()).toSet();
 * ```
 * @category types
 */
export class ImmutableArray<T> implements Iterable<T> {
  readonly #items: readonly T[];
  private constructor(items: T[]) {
    this.#items = Object.freeze(items);
    Object.freeze(this);
  }
  static from<T>(items: Iterable<T>): ImmutableArray<T> {
    return new ImmutableArray(Array.from(items));
  }
  get length() {
    return this.#items.length;
  }
  [Symbol.iterator]() {
    return this.#items[Symbol.iterator]();
  }
  at(index: number) {
    return this.#items.at(index);
  }
  isEmpty() {
    return this.length === 0;
  }
  isNonEmpty() {
    return isNonEmpty(this.#items);
  }
  hasAtLeast(n: number) {
    return hasAtLeast(this.#items, n);
  }
  only() {
    return only(this.#items);
  }
  append(item: T) {
    return new ImmutableArray([...this.#items, item]);
  }
  prepend(item: T) {
    return new ImmutableArray([item, ...this.#items]);
  }
  slice(start?: number, end?: number) {
    return new ImmutableArray(this.#items.slice(start, end));
  }
  map<U>(fn: Selector<T, U>) {
    return new ImmutableArray(guard("Arr.map", () => this.#items.map((item, i) => fn(item, i))));
  }
  flatMap<U>(fn: Selector<T, Iterable<U>>) {
    return guard("Arr.flatMap", () => {
      const out: U[] = [];
      for (const [index, item] of this.#items.entries()) {
        for (const value of fn(item, index)) out.push(value);
      }
      return new ImmutableArray(out);
    });
  }
  filter<S extends T>(fn: (item: T, index: number) => item is S): ImmutableArray<S>;
  filter(fn: Selector<T, boolean>): ImmutableArray<T>;
  filter(fn: Selector<T, boolean>) {
    return new ImmutableArray(guard("Arr.filter", () => this.#items.filter((item, i) => fn(item, i))));
  }
  filterMap<U, E>(fn: Selector<T, Result<U, E>>) {
    return new ImmutableArray(filterMap(this.#items, fn));
  }
  traverse<U, E>(fn: Selector<T, Result<U, E>>): Result<ImmutableArray<U>, E> {
    const result = traverse(this.#items, fn);
    if (!result.ok) return result;
    return Result.ok(new ImmutableArray(result.value));
  }
  reduce<B>(initial: B, fn: (acc: B, item: T, index: number) => B) {
    return guard("Arr.reduce", () => this.#items.reduce((acc, item, i) => fn(acc, item, i), initial));
  }
  partition<S extends T>(
    test: (item: T, index: number) => item is S,
  ): [ImmutableArray<S>, ImmutableArray<Exclude<T, S>>];
  partition(test: Selector<T, boolean>): [ImmutableArray<T>, ImmutableArray<T>];
  partition(test: Selector<T, boolean>): [ImmutableArray<T>, ImmutableArray<T>] {
    const [yes, no] = partition(this.#items, test);
    return [new ImmutableArray(yes), new ImmutableArray(no)];
  }
  partitionMap<U, E>(fn: Selector<T, Result<U, E>>): [ImmutableArray<U>, ImmutableArray<E>] {
    const [yes, no] = partitionMap(this.#items, fn);
    return [new ImmutableArray(yes), new ImmutableArray(no)];
  }
  uniqueBy(key: Selector<T, unknown>) {
    return new ImmutableArray(uniqueBy(this.#items, key));
  }
  indexBy<K extends PropertyKey>(key: Selector<T, K>) {
    return indexBy(this.#items, key);
  }
  countBy<K extends PropertyKey>(key: Selector<T, K>) {
    return countBy(this.#items, key);
  }
  groupByProp<P extends PropertyKey, U extends Record<P, PropertyKey>>(this: ImmutableArray<U>, prop: P) {
    return groupByProp(this.#items, prop);
  }
  sortBy(...rules: NonEmpty<Rule<T>>) {
    return new ImmutableArray(sortBy(this.#items, ...rules));
  }
  firstBy(...rules: NonEmpty<Rule<T>>) {
    return firstBy(this.#items, ...rules);
  }
  chunk(n: number) {
    return chunk(this.#items, n).map(groups => new ImmutableArray(groups));
  }
  zip<U>(other: readonly U[] | ImmutableArray<U>) {
    return new ImmutableArray(zip(this.#items, other instanceof ImmutableArray ? other.#items : other));
  }
  zipWith<U, R>(other: readonly U[] | ImmutableArray<U>, fn: (a: T, b: U, i: number) => R) {
    return new ImmutableArray(
      zipWith(this.#items, other instanceof ImmutableArray ? other.#items : other, fn),
    );
  }
  splitWhen(test: Selector<T, boolean>): [ImmutableArray<T>, ImmutableArray<T>] {
    const [left, right] = splitWhen(this.#items, test);
    return [new ImmutableArray(left), new ImmutableArray(right)];
  }
  toArray() {
    return this.#items.slice();
  }
  toSet() {
    return new Set(this);
  }
  toMap<K, V>(this: ImmutableArray<readonly [K, V]>) {
    return new Map(this);
  }
}

/**
 * Snapshot an iterable for method chaining.
 * @category construction
 */
export const from = /* @__PURE__ */ (() => ImmutableArray.from)();
/**
 * Start a chain with no items.
 * @category construction
 */
export const empty = <T = never>() => from<T>([]);
/**
 * Start a chain with the supplied items.
 * @category construction
 */
export function make<T = never>(...items: T[]): ImmutableArray<T>;
export function make<T extends unknown[]>(...items: T): ImmutableArray<T[number]>;
export function make(...items: unknown[]) {
  return from(items);
}
