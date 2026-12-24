/**
 * Look up, update, transform and combine maps without mutating the input.
 *
 * Use the functions on a native `Map`, or chain methods on an {@link ImmutableMap}
 * built with {@link of} or {@link from}. Updates that leave the map unchanged
 * return the original map.
 *
 * Keys use native `Map` equality (SameValueZero): objects match by identity and `NaN` matches
 * itself. Replacing a value keeps its key's position in iteration order. Callbacks that throw
 * become a `Panic`.
 *
 * `Map` shadows the global constructor. When you need both, import it under another name:
 * `import { Map as Maps } from "@d4ario0/stdx"`.
 *
 * @example
 * ```ts
 * import { Map } from "@d4ario0/stdx";
 *
 * const stock = Map.of(["pear", 2], ["lime", 1]);
 * const restocked = stock
 *   .modify("pear", n => n + 10)
 *   .upsert("kiwi", 5, n => n + 5)
 *   .filter(n => n > 1);
 *
 * restocked.toRecord(); // { pear: 12, kiwi: 5 }
 * stock.get("pear");    // 2: the original is unchanged
 * ```
 * @module
 */
import * as Equal from "./Equals.ts";
import * as Hash from "./Hash.ts";
import { guard } from "./_internal/guard.ts";
import type { Result } from "./Result.ts";
import * as Obj from "./Obj.ts";
import * as Iter from "./Stream/Iter.ts";

type Pair<K, V> = readonly [K, V];
type RecordKey<K> = K extends number ? `${K}` : K;

/**
 * A frozen, chainable map. Create one with {@link of}, {@link from}, {@link fromRecord} or
 * {@link empty}.
 *
 * Every method mirrors the module function of the same name, so `prices.set("tea", 3)` is
 * `Map.set(prices, "tea", 3)` that returns an `ImmutableMap` instead of a `ReadonlyMap`. It
 * implements `ReadonlyMap`, so you can pass it anywhere a read-only map is expected, but
 * `instanceof Map` is false. Call `toMap()` for an independent mutable copy, `toArray()` for
 * `[key, value]` pairs, or `toRecord()` for a plain object.
 *
 * Immutability is shallow: values keep their original references.
 *
 * @example
 * ```ts
 * const prices = Map.of(["apple", 10], ["pear", 5]);
 * const doubled = prices.set("banana", 20).map(price => price * 2);
 *
 * doubled.toRecord(); // { apple: 20, pear: 10, banana: 40 }
 * prices.size;        // 2
 * ```
 * @category types
 */
export class ImmutableMap<K, V> implements ReadonlyMap<K, V> {
  readonly #data: ReadonlyMap<K, V>;
  private constructor(data: ReadonlyMap<K, V>) {
    this.#data = data;
    Object.freeze(this);
  }
  /** Snapshot key-value pairs. Prefer the module's {@link from}. */
  static from<K, V>(items: Iterable<Pair<K, V>>): ImmutableMap<K, V> {
    return new ImmutableMap(new Map(items));
  }
  /** Number of keys. */
  get size() {
    return this.#data.size;
  }
  [Equal.symbol](other: unknown, compare: typeof Equal.equals = Equal.equals): boolean {
    if (!(other instanceof ImmutableMap) || this.size !== other.size) return false;
    for (const [key, value] of this.#data) {
      if (!other.#data.has(key) || !compare(value, other.#data.get(key))) return false;
    }
    return true;
  }
  [Hash.symbol](visit: typeof Hash.hash = Hash.hash): number {
    let result = this.size;
    for (const [key, value] of this.#data) result = (result + Math.imul(visit(key), 31) + visit(value)) | 0;
    return result;
  }

  [Symbol.iterator]() {
    return this.#data[Symbol.iterator]();
  }
  /** Iterate `[key, value]` pairs in insertion order. */
  entries() {
    return entries(this.#data);
  }
  /** Iterate keys in insertion order. */
  keys() {
    return keys(this.#data);
  }
  /** Iterate values in key insertion order. */
  values() {
    return values(this.#data);
  }
  /** Visit each entry, like `Map.prototype.forEach`. A throwing callback becomes a `Panic`. */
  forEach(fn: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown) {
    guard("Map.forEach", () => {
      for (const [key, value] of this) fn.call(thisArg, value, key, this);
    });
  }
  /** Whether the map has no entries. See {@link isEmpty}. */
  isEmpty() {
    return isEmpty(this.#data);
  }
  /** Whether the key is present, even when its value is `undefined`. See {@link has}. */
  has(key: K) {
    return has(this.#data, key);
  }
  /** The value for a key, or `undefined` on a miss. See {@link get}. */
  get(key: K) {
    return get(this.#data, key);
  }
  /** The value for a key, or the fallback's result when the key is absent. See {@link getOrElse}. */
  getOrElse<B>(key: K, fallback: () => B) {
    return getOrElse(this.#data, key, fallback);
  }
  private updated(data: ReadonlyMap<K, V>): ImmutableMap<K, V> {
    return data === this.#data ? this : new ImmutableMap(data);
  }
  /** Insert or replace a value. Returns this map when the value is already stored. See {@link set}. */
  set(key: K, value: V) {
    return this.updated(set(this.#data, key, value));
  }
  /** Remove a key. Returns this map when the key is absent. See {@link remove}. */
  remove(key: K) {
    return this.updated(remove(this.#data, key));
  }
  /** Transform the value of an existing key. Missing keys are left alone. See {@link modify}. */
  modify(key: K, fn: (value: V, key: K) => V) {
    return this.updated(modify(this.#data, key, fn));
  }
  /** Insert `initial` for a missing key, or transform the existing value. See {@link upsert}. */
  upsert(key: K, initial: V, fn: (value: V, key: K) => V) {
    return this.updated(upsert(this.#data, key, initial, fn));
  }
  /** Transform every value, keeping keys and order. See {@link map}. */
  map<B>(fn: (value: V, key: K) => B) {
    return new ImmutableMap(map(this.#data, fn));
  }
  /** Transform every key. On a collision the last value wins at the first position. See {@link mapKeys}. */
  mapKeys<L>(fn: (key: K, value: V) => L) {
    return new ImmutableMap(mapKeys(this.#data, fn));
  }
  /** Keep entries whose value passes the predicate. A type guard narrows the value type. See {@link filter}. */
  filter<B extends V>(fn: (value: V, key: K) => value is B): ImmutableMap<K, B>;
  filter(fn: (value: V, key: K) => boolean): ImmutableMap<K, V>;
  filter(fn: (value: V, key: K) => boolean) {
    return new ImmutableMap(filter(this.#data, fn));
  }
  /** Keep the `Ok` values of a fallible transform, dropping keys that return `Err`. See {@link filterMap}. */
  filterMap<B, E>(fn: (value: V, key: K) => Result<B, E>) {
    return new ImmutableMap(filterMap(this.#data, fn));
  }
  /** Fold entries into one value, in insertion order. See {@link reduce}. */
  reduce<B>(initial: B, fn: (acc: B, value: V, key: K) => B) {
    return reduce(this.#data, initial, fn);
  }
  /** Add every entry of `other`, which wins on shared keys. See {@link union}. */
  union<L, W>(other: ReadonlyMap<L, W>) {
    return new ImmutableMap(union(this.#data, other));
  }
  /** Keep this map's entries whose keys are also in `other`. See {@link intersection}. */
  intersection(other: ReadonlyMap<unknown, unknown>) {
    return new ImmutableMap(intersection(this.#data, other));
  }
  /** Keep this map's entries whose keys are not in `other`. See {@link difference}. */
  difference(other: ReadonlyMap<unknown, unknown>) {
    return new ImmutableMap(difference(this.#data, other));
  }
  /** Add every entry of `other`, combining values for shared keys with `fn`. See {@link mergeWith}. */
  mergeWith(other: ReadonlyMap<K, V>, fn: (left: V, right: V, key: K) => V) {
    return new ImmutableMap(mergeWith(this.#data, other, fn));
  }
  /** Copy the entries into a new array of `[key, value]` pairs. */
  toArray() {
    return Array.from(this.#data);
  }
  /** Copy the entries into an independent, mutable native `Map`. */
  toMap() {
    return new Map(this.#data);
  }
  /** Copy the entries into a plain object. Only for string, number or symbol keys. See {@link toRecord}. */
  toRecord<P extends PropertyKey>(this: ImmutableMap<P, V>) {
    return toRecord(this.#data);
  }
}

/**
 * Create an empty map. Give the key and value types, since there are no entries to infer them from.
 *
 * @example
 * ```ts
 * const counts = Map.empty<string, number>().set("a", 1);
 * counts.get("a"); // 1
 * ```
 * @category construction
 */
export const empty = <K = never, V = never>(): ImmutableMap<K, V> => ImmutableMap.from<K, V>([]);

/**
 * Create a map from `[key, value]` arguments. When a key repeats, the last value wins and keeps
 * the key's first position.
 *
 * @example
 * ```ts
 * const sizes = Map.of(["s", 36], ["m", 40], ["s", 38]);
 * sizes.toArray(); // [["s", 38], ["m", 40]]
 * ```
 * @category construction
 */
export function of<K = never, V = never>(...items: Pair<K, V>[]): ImmutableMap<K, V>;
export function of<T extends Pair<unknown, unknown>[]>(
  ...items: T
): ImmutableMap<T[number][0], T[number][1]>;
export function of(...items: Pair<unknown, unknown>[]): ImmutableMap<unknown, unknown> {
  return from(items);
}

/**
 * Snapshot any iterable of `[key, value]` pairs, such as a native `Map`, `Object.entries(...)` or
 * a generator. Later changes to the source don't affect the result.
 *
 * @example
 * ```ts
 * const live = new globalThis.Map([["a", 1]]);
 * const snapshot = Map.from(live);
 * live.set("b", 2);
 * snapshot.size; // 1
 * ```
 * @category construction
 */
export const from = <K, V>(items: Iterable<Pair<K, V>>): ImmutableMap<K, V> =>
  ImmutableMap.from(items);

/**
 * Create a map from an object's own enumerable string and symbol keys. Numeric property names
 * arrive as strings, because that is what they are at runtime.
 *
 * @example
 * ```ts
 * const limits = Map.fromRecord({ free: 3, pro: 50 });
 * limits.get("pro"); // 50
 * ```
 * @category construction
 */
export const fromRecord = <T extends object>(v: T): ImmutableMap<RecordKey<keyof T>, T[keyof T]> =>
  from(Obj.entries(v));

/**
 * Same as {@link from}.
 * @deprecated Use {@link from}.
 * @category construction
 */
export const fromIterable = from;

/**
 * Copy a map with string, number or symbol keys into a plain object. Number keys become strings.
 *
 * @example
 * ```ts
 * Map.toRecord(new globalThis.Map([["a", 1], ["b", 2]])); // { a: 1, b: 2 }
 * ```
 * @category conversion
 */
export const toRecord = <K extends PropertyKey, V>(v: ReadonlyMap<K, V>) => Obj.fromEntries(v);

/**
 * Iterate keys in insertion order.
 * @category inspection
 */
export const keys = <K, V>(v: ReadonlyMap<K, V>) => v.keys();

/**
 * Iterate values in key insertion order.
 * @category inspection
 */
export const values = <K, V>(v: ReadonlyMap<K, V>) => v.values();

/**
 * Iterate `[key, value]` pairs in insertion order.
 * @category inspection
 */
export const entries = <K, V>(v: ReadonlyMap<K, V>) => v.entries();

/**
 * Number of keys.
 * @category inspection
 */
export const size = <K, V>(v: ReadonlyMap<K, V>): number => v.size;

/**
 * Whether the map has no entries.
 * @category inspection
 */
export const isEmpty = <K, V>(v: ReadonlyMap<K, V>): boolean => v.size === 0;

/**
 * Whether the key is present. Unlike checking `get(...) !== undefined`, this is `true` for a key
 * whose value is `undefined`.
 *
 * @example
 * ```ts
 * const settings = Map.of<string, string | undefined>(["theme", undefined]);
 * Map.has(settings, "theme"); // true
 * Map.get(settings, "theme"); // undefined
 * ```
 * @category inspection
 */
export const has = <K, V>(v: ReadonlyMap<K, V>, key: K): boolean => v.has(key);

/**
 * Look up a value. A missing key returns `undefined`, not an error. Use {@link has} or
 * {@link getOrElse} when `undefined` is also a valid value.
 * @category inspection
 */
export const get = <K, V>(v: ReadonlyMap<K, V>, key: K): V | undefined => v.get(key);

/**
 * Look up a value, calling `fallback` only when the key is absent. A key that is present with the
 * value `undefined` returns `undefined`, not the fallback.
 *
 * @example
 * ```ts
 * const cache = Map.of(["home", "<h1>Home</h1>"]);
 * Map.getOrElse(cache, "about", () => "<h1>Not found</h1>"); // "<h1>Not found</h1>"
 * ```
 * @category inspection
 */
export const getOrElse = <K, V, B>(v: ReadonlyMap<K, V>, key: K, fallback: () => B): V | B =>
  v.has(key) ? (v.get(key) as V) : guard("Map.getOrElse", fallback);

/**
 * Insert a new key or replace a value. An existing key keeps its position. When the same value
 * (by `Object.is`) is already stored, the input map is returned unchanged.
 *
 * @example
 * ```ts
 * const before = new globalThis.Map([["a", 1]]);
 * const after = Map.set(before, "b", 2); // a new map: a → 1, b → 2
 * Map.set(after, "b", 2) === after;     // true: nothing changed
 * before.size;                          // 1
 * ```
 * @category updates
 */
export function set<K, V>(v: ReadonlyMap<K, V>, key: K, value: V): ReadonlyMap<K, V> {
  if (v.has(key) && Object.is(v.get(key), value)) return v;
  return new Map(v).set(key, value);
}

/**
 * Remove a key. When the key is absent, the input map is returned unchanged.
 * @category updates
 */
export function remove<K, V>(v: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> {
  if (!v.has(key)) return v;
  const out = new Map(v);
  out.delete(key);
  return out;
}

/**
 * Transform the value of an existing key. A missing key returns the input unchanged without
 * calling `fn`. Use {@link upsert} to also handle the missing case.
 *
 * @example
 * ```ts
 * const cart = Map.of(["tea", 1]);
 * cart.modify("tea", n => n + 1).get("tea");   // 2
 * cart.modify("cake", n => n + 1).has("cake"); // false
 * ```
 * @category updates
 */
export function modify<K, V>(v: ReadonlyMap<K, V>, key: K, fn: (value: V, key: K) => V): ReadonlyMap<K, V> {
  if (!v.has(key)) return v;
  return set(
    v,
    key,
    guard("Map.modify", () => fn(v.get(key) as V, key)),
  );
}

/**
 * Insert `initial` when the key is missing, otherwise replace the value with `fn(value)`. This is
 * the usual way to count or accumulate per key.
 *
 * @example
 * ```ts
 * const words = ["to", "be", "or", "not", "to", "be"];
 * const counts = words.reduce((acc, word) => acc.upsert(word, 1, n => n + 1), Map.empty<string, number>());
 * counts.toRecord(); // { to: 2, be: 2, or: 1, not: 1 }
 * ```
 * @category updates
 */
export function upsert<K, V>(
  v: ReadonlyMap<K, V>,
  key: K,
  initial: V,
  fn: (value: V, key: K) => V,
): ReadonlyMap<K, V> {
  return v.has(key) ? modify(v, key, fn) : set(v, key, initial);
}

/**
 * Transform every value. Keys and their order stay the same.
 *
 * @example
 * ```ts
 * Map.of(["apple", 10], ["pear", 5]).map(price => price * 2).toRecord(); // { apple: 20, pear: 10 }
 * ```
 * @category transformation
 */
export function map<K, V, B>(v: ReadonlyMap<K, V>, fn: (value: V, key: K) => B): ReadonlyMap<K, B> {
  return guard("Map.map", () => {
    const out = new Map<K, B>();
    for (const [key, value] of v) out.set(key, fn(value, key));
    return out;
  });
}

/**
 * Transform every key. When two keys map to the same new key, the later entry's value wins and
 * the earlier entry's position is kept.
 *
 * @example
 * ```ts
 * const headers = Map.of(["Content-Type", "text/html"], ["content-type", "text/plain"]);
 * headers.mapKeys(name => name.toLowerCase()).toRecord(); // { "content-type": "text/plain" }
 * ```
 * @category transformation
 */
export function mapKeys<K, V, B>(v: ReadonlyMap<K, V>, fn: (key: K, value: V) => B): ReadonlyMap<B, V> {
  return guard("Map.mapKeys", () => {
    const out = new Map<B, V>();
    for (const [key, value] of v) out.set(fn(key, value), value);
    return out;
  });
}

/**
 * Keep the entries whose value passes the predicate. With a type guard, the result has the
 * narrowed value type.
 *
 * @example
 * ```ts
 * const scores = Map.of<string, number | null>(["ana", 9], ["bo", null]);
 * scores.filter((score): score is number => score !== null).toRecord(); // { ana: 9 }
 * ```
 * @category transformation
 */
export function filter<K, V, B extends V>(
  v: ReadonlyMap<K, V>,
  fn: (value: V, key: K) => value is B,
): ReadonlyMap<K, B>;
export function filter<K, V>(v: ReadonlyMap<K, V>, fn: (value: V, key: K) => boolean): ReadonlyMap<K, V>;
export function filter<K, V>(v: ReadonlyMap<K, V>, fn: (value: V, key: K) => boolean): ReadonlyMap<K, V> {
  return guard("Map.filter", () => {
    const out = new Map<K, V>();
    for (const [key, value] of v) if (fn(value, key)) out.set(key, value);
    return out;
  });
}

/**
 * Run a fallible transform on every value. Keys whose result is `Ok` keep the new value; keys
 * whose result is `Err` are dropped. Use it to keep the entries that parse.
 *
 * @example
 * ```ts
 * import { Map } from "@d4ario0/stdx";
 * import { Num } from "@d4ario0/stdx";
 *
 * const form = Map.of(["age", "42"], ["height", "tall"]);
 * form.filterMap(Num.parseInteger).toRecord(); // { age: 42 }
 * ```
 * @category transformation
 */
export function filterMap<K, V, B, E>(
  v: ReadonlyMap<K, V>,
  fn: (value: V, key: K) => Result<B, E>,
): ReadonlyMap<K, B> {
  return new Map(Iter.filterMap(v, ([key, value]) => fn(value, key).map((item) => [key, item] as const) as Result<readonly [K, B], E>));
}

/**
 * Fold the entries into one value, in insertion order.
 *
 * @example
 * ```ts
 * const cart = Map.of(["tea", 3], ["cake", 2]);
 * cart.reduce(0, (total, quantity) => total + quantity); // 5
 * ```
 * @category transformation
 */
export function reduce<K, V, B>(v: ReadonlyMap<K, V>, initial: B, fn: (acc: B, value: V, key: K) => B): B {
  return guard("Map.reduce", () => {
    let acc = initial;
    for (const [key, value] of v) acc = fn(acc, value, key);
    return acc;
  });
}

/**
 * Add every entry of `other`. On a shared key the value from `other` wins and the key keeps its
 * position from `v`. Use {@link mergeWith} to combine the two values instead.
 *
 * @example
 * ```ts
 * const defaults = Map.of(["theme", "light"], ["lang", "en"]);
 * defaults.union(Map.of(["theme", "dark"])).toRecord(); // { theme: "dark", lang: "en" }
 * ```
 * @category combining
 */
export function union<K, V, L, W>(v: ReadonlyMap<K, V>, other: ReadonlyMap<L, W>): ReadonlyMap<K | L, V | W> {
  const out = new Map<K | L, V | W>(v);
  for (const [key, value] of other) out.set(key, value);
  return out;
}

/**
 * Keep the entries of `v` whose keys also appear in `other`. Values always come from `v`.
 *
 * @example
 * ```ts
 * const prices = Map.of(["tea", 3], ["cake", 4], ["jam", 2]);
 * prices.intersection(Map.of(["tea", 1], ["jam", 5])).toRecord(); // { tea: 3, jam: 2 }
 * ```
 * @category combining
 */
export const intersection = <K, V>(
  v: ReadonlyMap<K, V>,
  other: ReadonlyMap<unknown, unknown>,
): ReadonlyMap<K, V> => filter(v, (_, key) => other.has(key));

/**
 * Keep the entries of `v` whose keys do not appear in `other`.
 *
 * @example
 * ```ts
 * const all = Map.of(["a", 1], ["b", 2], ["c", 3]);
 * all.difference(Map.of(["b", 0])).toRecord(); // { a: 1, c: 3 }
 * ```
 * @category combining
 */
export const difference = <K, V>(
  v: ReadonlyMap<K, V>,
  other: ReadonlyMap<unknown, unknown>,
): ReadonlyMap<K, V> => filter(v, (_, key) => !other.has(key));

/**
 * Add every entry of `other`, calling `fn(left, right, key)` only for keys present in both maps.
 * Keys found in just one map keep their value.
 *
 * @example
 * ```ts
 * const monday = Map.of(["tea", 3], ["cake", 1]);
 * const tuesday = Map.of(["tea", 2], ["jam", 4]);
 * monday.mergeWith(tuesday, (a, b) => a + b).toRecord(); // { tea: 5, cake: 1, jam: 4 }
 * ```
 * @category combining
 */
export function mergeWith<K, V>(
  v: ReadonlyMap<K, V>,
  other: ReadonlyMap<K, V>,
  fn: (left: V, right: V, key: K) => V,
): ReadonlyMap<K, V> {
  return guard("Map.mergeWith", () => {
    const out = new Map(v);
    for (const [key, value] of other) out.set(key, v.has(key) ? fn(v.get(key) as V, value, key) : value);
    return out;
  });
}

/**
 * Same as {@link of}.
 * @deprecated Use {@link of}.
 * @category construction
 */
export const make = of;
