/**
 * Store values by string key in an immutable trie. Look up exact keys, list
 * matches for an autocomplete prefix or find the longest matching route.
 *
 * Updates share unchanged branches with the original trie. Use {@link get} for
 * an exact key and {@link longestPrefixOf} to match the start of an input.
 *
 * Keys are compared exactly: case-sensitive, with no Unicode normalization. Iteration is in
 * ascending JavaScript string order (UTF-16 code units), so `"B"` comes before `"a"`. The empty
 * string is a valid key, and it is a prefix of every input, which makes it a natural fallback
 * route. Callbacks that throw become a `Panic`.
 *
 * @example
 * ```ts
 * import * as Trie from "@d4ario0/stdx/trie";
 *
 * const routes = Trie.of(["/", "home"], ["/users/", "users"], ["/users/me", "profile"]);
 *
 * routes.longestPrefixOf("/users/42"); // ["/users/", "users"]
 * routes.longestPrefixOf("/about");    // ["/", "home"]
 * Array.from(routes.keysWithPrefix("/users")); // ["/users/", "/users/me"]
 * ```
 * @module
 */
import * as Maps from "./Map.ts";
import type { Result } from "./Result.ts";
import { guard } from "./_internal/guard.ts";

type Entry<V> = readonly [string, V];
interface Node<V> {
  readonly entry?: Entry<V>;
  readonly children: ReadonlyMap<string, Node<V>>;
}

const root = /* @__PURE__ */ Symbol("Trie.root");

const construct = /* @__PURE__ */ Symbol("Trie.construct");
/**
 * An immutable trie. Create one with {@link of}, {@link from} or {@link empty}.
 *
 * Methods mirror the functions of the same name in `@d4ario0/stdx/trie`, so `trie.insert("k", v)`
 * is `insert(trie, "k", v)`. Iterating yields `[key, value]` pairs in ascending key order, and
 * `size` is the number of keys. Use `toMap()` for a native `Map`.
 * @category types
 */
export class Trie<V> implements Iterable<[string, V]> {
  readonly [root]: Node<V>;
  /** Number of keys. */
  readonly size: number;
  private constructor(node: Node<V>, size: number) {
    this[root] = node;
    this.size = size;
    Object.freeze(this);
  }
  static [construct]<V>(node: Node<V>, size: number) {
    return new Trie(node, size);
  }
  /** Create a trie from `[key, value]` arguments. See {@link of}. */
  static of<T extends Entry<unknown>[]>(...items: T): Trie<T[number][1]> {
    return of(...items);
  }
  /**
   * Same as `Trie.of`.
   * @deprecated Use `Trie.of`.
   */
  static make<T extends Entry<unknown>[]>(...items: T): Trie<T[number][1]> {
    return of(...items);
  }
  /** Create a trie from an iterable of `[key, value]` pairs. See {@link from}. */
  static from<V>(items: Iterable<Entry<V>>): Trie<V> {
    return from(items);
  }
  /** Create a trie with no keys. See {@link empty}. */
  static empty<V = never>(): Trie<V> {
    return empty();
  }
  [Symbol.iterator]() {
    return walk(this[root]);
  }
  /** Whether the trie has no keys. */
  isEmpty() {
    return isEmpty(this);
  }
  /** Whether the exact key is stored, even with the value `undefined`. See {@link has}. */
  has(key: string) {
    return has(this, key);
  }
  /** The value for the exact key, or `undefined`. See {@link get}. */
  get(key: string) {
    return get(this, key);
  }
  /** The longest stored key that `input` starts with, as `[key, value]`. See {@link longestPrefixOf}. */
  longestPrefixOf(input: string) {
    return longestPrefixOf(this, input);
  }
  /** Return a trie with the key set to `value`. See {@link insert}. */
  insert(key: string, value: V) {
    return insert(this, key, value);
  }
  /** Return a trie with all the pairs inserted, in order. See {@link insertMany}. */
  insertMany(items: Iterable<Entry<V>>) {
    return insertMany(this, items);
  }
  /** Return a trie without the exact key. Longer keys that start with it stay. See {@link remove}. */
  remove(key: string) {
    return remove(this, key);
  }
  /** Return a trie without any of the keys. See {@link removeMany}. */
  removeMany(keys: Iterable<string>) {
    return removeMany(this, keys);
  }
  /** Transform the value of an existing key. Missing keys are left alone. See {@link modify}. */
  modify(key: string, fn: (value: V) => V) {
    return modify(this, key, fn);
  }
  /** Iterate `[key, value]` pairs in ascending key order. */
  entries() {
    return entries(this);
  }
  /** Iterate keys in ascending order. */
  keys() {
    return keys(this);
  }
  /** Iterate values in ascending key order. */
  values() {
    return values(this);
  }
  /** Iterate `[key, value]` pairs whose key starts with `prefix`. See {@link entriesWithPrefix}. */
  entriesWithPrefix(prefix: string) {
    return entriesWithPrefix(this, prefix);
  }
  /** Iterate keys that start with `prefix`. See {@link keysWithPrefix}. */
  keysWithPrefix(prefix: string) {
    return keysWithPrefix(this, prefix);
  }
  /** Iterate values whose key starts with `prefix`. See {@link valuesWithPrefix}. */
  valuesWithPrefix(prefix: string) {
    return valuesWithPrefix(this, prefix);
  }
  /** Pairs whose key starts with `prefix`, as a new array. See {@link toEntriesWithPrefix}. */
  toEntriesWithPrefix(prefix: string) {
    return toEntriesWithPrefix(this, prefix);
  }
  /** All `[key, value]` pairs in key order, as a new array. */
  toEntries() {
    return toEntries(this);
  }
  /** Same as `toEntries()`. */
  toArray() {
    return toEntries(this);
  }
  /** Copy the entries into a new, mutable native `Map`, in key order. */
  toMap() {
    return new Map(this);
  }
  /** Visit each value and key in key order. See {@link forEach}. */
  forEach(fn: (value: V, key: string) => void) {
    forEach(this, fn);
  }
  /** Fold the entries into one value, in key order. See {@link reduce}. */
  reduce<A>(initial: A, fn: (acc: A, value: V, key: string) => A) {
    return reduce(this, initial, fn);
  }
  /** Transform every value, keeping the keys. See {@link map}. */
  map<A>(fn: (value: V, key: string) => A) {
    return map(this, fn);
  }
  /** Keep the entries that pass the predicate. A type guard narrows the value type. See {@link filter}. */
  filter<A extends V>(fn: (value: V, key: string) => value is A): Trie<A>;
  filter(fn: (value: V, key: string) => boolean): Trie<V>;
  filter(fn: (value: V, key: string) => boolean) {
    return filter(this, fn);
  }
  /** Keep the `Ok` values of a fallible transform, dropping keys that return `Err`. See {@link filterMap}. */
  filterMap<A, E>(fn: (value: V, key: string) => Result<A, E>) {
    return filterMap(this, fn);
  }
  /** Drop the keys whose value is `undefined`. See {@link compact}. */
  compact() {
    return compact(this);
  }
}
const create = /* @__PURE__ */ (() => Trie[construct])();

const vacant: Node<never> = { children: new Map() };

/**
 * Create a trie with no keys. Give the value type, since there are no values to infer it from.
 *
 * @example
 * ```ts
 * const words = Trie.empty<number>().insert("tea", 1);
 * words.get("tea"); // 1
 * ```
 * @category construction
 */
export const empty = <V = never>(): Trie<V> => create<V>(vacant, 0);

/**
 * Create a trie from any iterable of `[key, value]` pairs, such as a `Map` or `Object.entries(...)`.
 * When a key repeats, the last value wins.
 *
 * @example
 * ```ts
 * const commands = Trie.from(Object.entries({ build: 1, bundle: 2, test: 3 }));
 * Array.from(commands.keysWithPrefix("bu")); // ["build", "bundle"]
 * ```
 * @category construction
 */
export const from = <V>(items: Iterable<Entry<V>>): Trie<V> => insertMany(empty<V>(), items);

/**
 * Create a trie from `[key, value]` arguments. When a key repeats, the last value wins.
 *
 * @example
 * ```ts
 * const t = Trie.of(["car", 1], ["cart", 2], ["cat", 3]);
 * t.size; // 3
 * ```
 * @category construction
 */
export function of<T extends Entry<unknown>[]>(...items: T): Trie<T[number][1]> {
  return from<T[number][1]>(items);
}

/**
 * Number of keys, the same as `trie.size`. Takes constant time.
 * @category inspection
 */
export const size = <V>(v: Trie<V>): number => v.size;

/**
 * Whether the trie has no keys.
 * @category inspection
 */
export const isEmpty = <V>(v: Trie<V>): boolean => v.size === 0;

function find<V>(v: Trie<V>, key: string): Node<V> | undefined {
  let node = v[root];
  for (let i = 0; i < key.length; i++) {
    const child = node.children.get(key[i]!);
    if (!child) return;
    node = child;
  }
  return node;
}

/**
 * The value stored under exactly `key`, or `undefined` when it is missing. A key that only
 * starts a longer key is not a match. Use {@link has} when `undefined` is also a stored value.
 *
 * @example
 * ```ts
 * const t = Trie.of(["cart", 2]);
 * t.get("cart"); // 2
 * t.get("car");  // undefined: only a prefix of "cart"
 * ```
 * @category inspection
 */
export const get = <V>(v: Trie<V>, key: string): V | undefined => find(v, key)?.entry?.[1];

/**
 * Whether exactly `key` is stored, including keys whose value is `undefined`.
 * @category inspection
 */
export const has = <V>(v: Trie<V>, key: string): boolean => find(v, key)?.entry !== undefined;

/**
 * Find the longest stored key that `input` starts with, and return it with its value as a new
 * `[key, value]` pair. Returns `undefined` when no stored key is a prefix of `input`. The empty
 * key, if stored, matches every input.
 *
 * @example
 * ```ts
 * const t = Trie.of(["", "fallback"], ["car", 1], ["cart", 2]);
 * t.longestPrefixOf("cartoon"); // ["cart", 2]
 * t.longestPrefixOf("cargo");   // ["car", 1]
 * t.longestPrefixOf("dog");     // ["", "fallback"]
 * ```
 * @category search
 */
export function longestPrefixOf<V>(v: Trie<V>, input: string): [string, V] | undefined {
  let node = v[root];
  let best = node.entry;
  for (let i = 0; i < input.length; i++) {
    const child = node.children.get(input[i]!);
    if (!child) break;
    node = child;
    if (node.entry) best = node.entry;
  }
  return best && [...best];
}

// Copy only the search path, pruning branches made empty by a deletion.
// Iterative descent and reconstruction also work for very long keys.
function update<V>(v: Trie<V>, key: string, entry?: Entry<V>): Trie<V> {
  const path: Node<V>[] = [];
  let node = v[root];
  for (let i = 0; i < key.length; i++) {
    path.push(node);
    const child = node.children.get(key[i]!);
    if (!child && !entry) return v;
    node = child ?? vacant;
  }
  if (!entry && !node.entry) return v;
  if (entry && node.entry && Object.is(entry[1], node.entry[1])) return v;
  const count = v.size + Number(!!entry) - Number(!!node.entry);
  node = { entry, children: node.children };
  for (let i = path.length - 1; i >= 0; i--) {
    const parent = path[i];
    const children = node.entry || node.children.size
      ? Maps.set(parent!.children, key[i]!, node)
      : Maps.remove(parent!.children, key[i]!);
    node = { entry: parent!.entry, children };
  }
  return create(node, count);
}

/**
 * Return a trie with `key` set to `value`. The original trie is unchanged. When the same value (by
 * `Object.is`) is already stored, the same trie is returned.
 *
 * @example
 * ```ts
 * const before = Trie.of(["a", 1]);
 * const after = before.insert("ab", 2);
 * [before.size, after.size]; // [1, 2]
 * ```
 * @category updates
 */
export const insert = <V>(v: Trie<V>, key: string, value: V): Trie<V> => update(v, key, [key, value]);

/**
 * Return a trie with every pair inserted, in order. When a key repeats, the last value wins.
 * @category updates
 */
export function insertMany<V>(v: Trie<V>, items: Iterable<Entry<V>>): Trie<V> {
  for (const [key, value] of items) v = insert(v, key, value);
  return v;
}

/**
 * Return a trie without exactly `key`. Longer keys that start with it are kept. A missing key
 * returns the same trie.
 *
 * @example
 * ```ts
 * const t = Trie.of(["car", 1], ["cart", 2]);
 * Array.from(t.remove("car").keys()); // ["cart"]
 * ```
 * @category updates
 */
export const remove = <V>(v: Trie<V>, key: string): Trie<V> => update(v, key);

/**
 * Return a trie without any of the given keys. Missing keys are ignored.
 * @category updates
 */
export function removeMany<V>(v: Trie<V>, keys: Iterable<string>): Trie<V> {
  for (const key of keys) v = remove(v, key);
  return v;
}

/**
 * Return a trie where the value under `key` is replaced by `fn(value)`. A missing key returns the
 * same trie without calling `fn`.
 *
 * @example
 * ```ts
 * const hits = Trie.of(["/home", 1]);
 * hits.modify("/home", n => n + 1).get("/home"); // 2
 * ```
 * @category updates
 */
export function modify<V>(v: Trie<V>, key: string, fn: (value: V) => V): Trie<V> {
  const entry = find(v, key)?.entry;
  return entry ? insert(v, key, guard("Trie callback", () => fn(entry[1]))) : v;
}

function* walk<V>(start?: Node<V>): IterableIterator<[string, V]> {
  if (!start) return;
  const stack = [start];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.entry) yield [...node.entry];
    const keys = Array.from(node.children.keys()).sort();
    for (let i = keys.length - 1; i >= 0; i--) stack.push(node.children.get(keys[i]!)!);
  }
}

/**
 * Iterate `[key, value]` pairs in ascending key order. Iterating the trie itself does the same.
 * @category traversal
 */
export const entries = <V>(v: Trie<V>) => walk(v[root]);

/**
 * Every `[key, value]` pair in ascending key order, as a new array.
 * @category conversion
 */
export const toEntries = <V>(v: Trie<V>) => Array.from(v);

/**
 * Iterate the `[key, value]` pairs whose key starts with `prefix`, in ascending key order. The
 * prefix itself is included when it is stored. An empty prefix matches every key.
 *
 * @example
 * ```ts
 * const t = Trie.of(["car", 1], ["cart", 2], ["cat", 3]);
 * Array.from(t.entriesWithPrefix("car")); // [["car", 1], ["cart", 2]]
 * ```
 * @category search
 */
export const entriesWithPrefix = <V>(v: Trie<V>, prefix: string) => walk(find(v, prefix));

/**
 * The pairs whose key starts with `prefix`, as a new array. See {@link entriesWithPrefix}.
 * @category search
 */
export const toEntriesWithPrefix = <V>(v: Trie<V>, prefix: string) => Array.from(entriesWithPrefix(v, prefix));

/**
 * Iterate the keys that start with `prefix`, in ascending order. Use it for autocomplete; stop
 * iterating early to show only the first few.
 *
 * @example
 * ```ts
 * const words = Trie.of(["tea", 1], ["team", 2], ["tear", 3], ["ten", 4]);
 * Array.from(words.keysWithPrefix("tea")); // ["tea", "team", "tear"]
 * ```
 * @category search
 */
export function* keysWithPrefix<V>(v: Trie<V>, prefix: string): IterableIterator<string> {
  for (const [key] of entriesWithPrefix(v, prefix)) yield key;
}

/**
 * Iterate the values whose key starts with `prefix`, in ascending key order.
 * @category search
 */
export function* valuesWithPrefix<V>(v: Trie<V>, prefix: string): IterableIterator<V> {
  for (const [, value] of entriesWithPrefix(v, prefix)) yield value;
}

/**
 * Iterate every key in ascending order.
 * @category traversal
 */
export const keys = <V>(v: Trie<V>) => keysWithPrefix(v, "");

/**
 * Iterate every value in ascending key order.
 * @category traversal
 */
export const values = <V>(v: Trie<V>) => valuesWithPrefix(v, "");

/**
 * Call `fn(value, key)` for each entry, in ascending key order.
 * @category traversal
 */
export function forEach<V>(v: Trie<V>, fn: (value: V, key: string) => void): void {
  guard("Trie callback", () => {
    for (const [key, value] of v) fn(value, key);
  });
}

/**
 * Fold the entries into one value, in ascending key order.
 *
 * @example
 * ```ts
 * Trie.of(["a", 1], ["b", 2]).reduce(0, (sum, n) => sum + n); // 3
 * ```
 * @category transformation
 */
export function reduce<V, A>(v: Trie<V>, initial: A, fn: (acc: A, value: V, key: string) => A): A {
  let acc = initial;
  forEach(v, (value, key) => { acc = fn(acc, value, key); });
  return acc;
}

/**
 * Return a trie with every value transformed. The keys stay the same.
 *
 * @example
 * ```ts
 * Trie.of(["a", 1], ["b", 2]).map(n => n * 10).toEntries(); // [["a", 10], ["b", 20]]
 * ```
 * @category transformation
 */
export function map<V, A>(v: Trie<V>, fn: (value: V, key: string) => A): Trie<A> {
  return reduce(v, empty<A>(), (out, value, key) => insert(out, key, fn(value, key)));
}

/**
 * Return a trie with only the entries that pass the predicate. With a type guard, the result has
 * the narrowed value type.
 *
 * @example
 * ```ts
 * const t = Trie.of(["draft/a", false], ["post/b", true]);
 * Array.from(t.filter(published => published).keys()); // ["post/b"]
 * ```
 * @category transformation
 */
export function filter<V, A extends V>(v: Trie<V>, fn: (value: V, key: string) => value is A): Trie<A>;
export function filter<V>(v: Trie<V>, fn: (value: V, key: string) => boolean): Trie<V>;
export function filter<V>(v: Trie<V>, fn: (value: V, key: string) => boolean): Trie<V> {
  return reduce(v, v, (out, value, key) => fn(value, key) ? out : remove(out, key));
}

/**
 * Run a fallible transform on every value. Keys whose result is `Ok` keep the new value; keys
 * whose result is `Err` are dropped.
 *
 * @example
 * ```ts
 * import { Num } from "@d4ario0/stdx";
 *
 * const raw = Trie.of(["age", "42"], ["height", "tall"]);
 * raw.filterMap(Num.parseInteger).toEntries(); // [["age", 42]]
 * ```
 * @category transformation
 */
export function filterMap<V, A, E>(v: Trie<V>, fn: (value: V, key: string) => Result<A, E>): Trie<A> {
  return reduce(v, empty<A>(), (out, value, key) => {
    const result = fn(value, key);
    return result.ok ? insert(out, key, result.value) : out;
  });
}

/**
 * Return a trie without the keys whose value is `undefined`. `null`, `0`, `""` and `false` are kept.
 *
 * @example
 * ```ts
 * Trie.of(["a", undefined], ["b", null]).compact().toEntries(); // [["b", null]]
 * ```
 * @category transformation
 */
export const compact = <V>(v: Trie<V>): Trie<Exclude<V, undefined>> =>
  filter(v, (value): value is Exclude<V, undefined> => value !== undefined);

/**
 * Same as {@link from}.
 * @deprecated Use {@link from}.
 * @category construction
 */
export const fromIterable = from;

/**
 * Same as {@link of}.
 * @deprecated Use {@link of}.
 * @category construction
 */
export const make = of;
