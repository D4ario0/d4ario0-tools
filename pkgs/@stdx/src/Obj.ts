/**
 * Shallow operations on plain data records: reading keys, building objects, copying with
 * changes, and transforming values or keys.
 *
 * Updates return new objects without mutating the source. Enumeration covers own
 * enumerable string and symbol keys. Numeric keys appear as strings, as in JavaScript. Copies are
 * ordinary objects with data properties, including when a key is named `"__proto__"`.
 *
 * Reading an own property that is missing returns `undefined`, and {@link has} tells a missing
 * key apart from one whose value is `undefined`. A callback that throws produces a `Panic`.
 *
 * @example
 * ```ts
 * import { Obj } from "@d4ario0/stdx";
 *
 * const user = { id: 1, name: "Ada", secret: "x" };
 * Obj.pick(user, ["id", "name"]); // { id: 1, name: "Ada" }
 * Obj.omit(user, ["secret"]); // { id: 1, name: "Ada" }
 * Obj.mapValues({ a: 2, b: 3 }, n => n * 2); // { a: 4, b: 6 }
 * ```
 *
 * @module
 */
import { guard } from "./_internal/guard.ts";
import { TaggedError } from "./Data/TaggedErrors.ts";
import { Result } from "./Result.ts";

type RuntimeKey<K> = K extends number ? `${K}` : K;
type Key<T> = RuntimeKey<keyof T>;
type Entry<T> = { [K in keyof T]-?: [RuntimeKey<K>, T[K]] }[keyof T];
type Pair = readonly [PropertyKey, unknown];
type Merge<T, U> = Omit<T, keyof U> & U;

/**
 * {@link update} was asked to transform a property that does not exist as an own property.
 * Inherited properties do not count.
 *
 * @category errors
 */
export class MissingKeyError extends /* @__PURE__ */ TaggedError("Obj.MissingKeyError")<{
  /** The key that was not found. */
  key: PropertyKey;
  message: string;
}> {}

const missing = (key: PropertyKey) =>
  Result.error(new MissingKeyError({ key, message: `Missing own property ${String(key)}` }));

/**
 * Type guard for any non-null object, including arrays, functions and class instances.
 *
 * @param v - Any value.
 * @returns `true` for objects (and functions are excluded; see {@link isPlainObject} for records).
 * @example
 * ```ts
 * Obj.isObject([]); // true
 * Obj.isObject(null); // false
 * ```
 * @category inspection
 */
export const isObject = (v: unknown): v is object => typeof v === "object" && v !== null;

/**
 * Type guard for records: objects whose prototype is `Object.prototype` or `null`. Arrays, class
 * instances, `Date`s and `Map`s are rejected.
 *
 * @param v - Any value.
 * @returns `true` for a plain data record.
 * @example
 * ```ts
 * Obj.isPlainObject({ a: 1 }); // true
 * Obj.isPlainObject(Object.create(null)); // true
 * Obj.isPlainObject(new Date()); // false
 * ```
 * @category inspection
 */
export const isPlainObject = (v: unknown): v is Record<PropertyKey, unknown> => {
  if (!isObject(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === null || proto === Object.prototype;
};

/**
 * Whether the object has the key as an own property. Includes non-enumerable own properties, and
 * excludes inherited ones (such as `toString`).
 *
 * @param v - The object to inspect.
 * @param key - The key to look for.
 * @returns `true` when the key is an own property, even if its value is `undefined`.
 * @example
 * ```ts
 * Obj.has({ a: undefined }, "a"); // true
 * Obj.has({}, "toString"); // false
 * ```
 * @category inspection
 */
export function has<T extends object, K extends PropertyKey>(
  v: T, key: K & SingleKey<K>,
): v is T & Record<K, unknown>;
export function has(v: object, key: PropertyKey): boolean;
export function has(v: object, key: PropertyKey): boolean {
  return Object.hasOwn(v, key);
}

const enumerable = (v: object, key: PropertyKey) =>
  Object.prototype.propertyIsEnumerable.call(v, key);

const ownKeys = <T extends object>(v: T): Key<T>[] =>
  Reflect.ownKeys(v).filter(key => enumerable(v, key)) as Key<T>[];

/**
 * Whether the object has no enumerable own keys. Non-enumerable properties are ignored.
 *
 * @param v - The object to test.
 * @returns `true` when {@link keys} would return an empty array.
 * @example
 * ```ts
 * Obj.isEmpty({}); // true
 * Obj.isEmpty({ a: undefined }); // false
 * ```
 * @category inspection
 */
export const isEmpty = (v: object): boolean => !Reflect.ownKeys(v).some(key => enumerable(v, key));

/**
 * Whether the object has at least one enumerable own key. The negation of {@link isEmpty}.
 *
 * @param v - The object to test.
 * @returns `true` when there is at least one enumerable own key.
 * @example
 * ```ts
 * Obj.isNonEmpty({ a: 1 }); // true
 * ```
 * @category inspection
 */
export const isNonEmpty = (v: object): boolean => !isEmpty(v);

/**
 * Look up an own property. Use {@link has} to distinguish a missing property from one whose value
 * is explicitly `undefined`. Inherited properties are not returned.
 *
 * @param v - The object to read.
 * @param key - The property key.
 * @returns The value, or `undefined` if the property is missing or inherited.
 * @example
 * ```ts
 * Obj.get({ name: "Ada" }, "nickname") ?? "guest"; // "guest"
 * Obj.get({}, "toString"); // undefined
 * ```
 * @category inspection
 */
export function get<T extends object, K extends keyof T>(v: T, key: K): T[K] | undefined;
export function get(v: object, key: PropertyKey): unknown;
export function get(v: object, key: PropertyKey): unknown {
  return has(v, key) ? Reflect.get(v, key) : undefined;
}

/**
 * Build a reusable reader for one property, for use with `map`, `filter` and similar.
 *
 * @param key - The property to read.
 * @returns A function that returns the property of an object, or `undefined` if it is missing.
 * @example
 * ```ts
 * [{ id: 1 }, { id: 2 }].map(Obj.prop("id")); // [1, 2]
 * ```
 * @category inspection
 */
export const prop = <K extends PropertyKey>(key: K) =>
  <T extends Record<K, unknown>>(v: T): T[K] | undefined => get(v, key);

/**
 * Enumerable own keys in JavaScript property order: integer keys ascending, then strings in
 * insertion order, then symbols.
 *
 * @param v - The object to enumerate.
 * @returns The keys.
 * @example
 * ```ts
 * Obj.keys({ b: 1, a: 2 }); // ["b", "a"]
 * ```
 * @category inspection
 */
export const keys = <T extends object>(v: T): Key<T>[] => ownKeys(v);

/**
 * Enumerable own values, in the same order as {@link keys}.
 *
 * @param v - The object to read.
 * @returns The values.
 * @example
 * ```ts
 * Obj.values({ a: 1, b: 2 }); // [1, 2]
 * ```
 * @category inspection
 */
export const values = <T extends object>(v: T): T[keyof T][] =>
  ownKeys(v).map(key => v[key as keyof T]);

/**
 * Enumerable own `[key, value]` pairs. Each tuple keeps the association between its key and value
 * types, so a union-valued object yields a union of tuples.
 *
 * @param v - The object to read.
 * @returns The pairs, in {@link keys} order.
 * @example
 * ```ts
 * for (const [k, v] of Obj.entries({ a: 1 })) console.log(k, v);
 * ```
 * @category inspection
 */
export const entries = <T extends object>(v: T): Entry<T>[] =>
  ownKeys(v).map(key => [key, v[key as keyof T]] as Entry<T>);

type PossibleEntries<E extends Pair> = { [P in E as RuntimeKey<P[0]>]?: P[1] };
type SingleKey<K, All = K> = K extends PropertyKey
  ? string extends K ? never : number extends K ? never : symbol extends K ? never :
    [All] extends [K] ? K : never
  : never;

// A fixed tuple guarantees literal keys. Fold left to model overwrites, including 1 and "1".
type FromEntries<E extends readonly Pair[], Out = {}> =
  E extends readonly [infer Head extends Pair, ...infer Tail extends Pair[]]
    ? [SingleKey<Head[0]>] extends [never]
      ? PossibleEntries<E[number] | Entry<Out>>
      : FromEntries<Tail, Merge<Out, Record<RuntimeKey<Head[0]>, Head[1]>>>
    : E extends readonly [] ? { [K in keyof Out]: Out[K] } : PossibleEntries<E[number] | Entry<Out>>;

/**
 * Build an object from `[key, value]` pairs. With a literal tuple of pairs, the result type has
 * each key. For a later duplicate key, the last value wins.
 *
 * Use the iterable overload for dynamic data; its keys are then optional in the type.
 *
 * @param items - A tuple of pairs (typed precisely) or any iterable of pairs.
 * @returns The new object.
 * @example
 * ```ts
 * Obj.fromEntries([["a", 1], ["b", "x"]]); // { a: 1, b: "x" }, typed with both keys
 * Obj.fromEntries(new Map([["k", true]])); // { k: true } at runtime; keys are optional in the type
 * ```
 * @category construction
 */
export function fromEntries<const E extends readonly Pair[]>(items: E): FromEntries<E>;
export function fromEntries<const E extends Pair>(items: Iterable<E>): PossibleEntries<E>;
export function fromEntries(items: Iterable<Pair>): object {
  return Object.fromEntries(items);
}

type KnownKeys<K extends readonly PropertyKey[]> =
  K extends readonly [infer H, ...infer Rest extends PropertyKey[]] ? SingleKey<H> | KnownKeys<Rest> : never;

/**
 * Build a record by calling `make` for each key in order. A throw inside `make` is a defect (`Panic`).
 * With duplicate keys, the last call wins.
 *
 * @param keys - The keys to visit. A tuple gives precise result keys; any iterable gives optional keys.
 * @param make - Produces the value for each key.
 * @returns The record.
 * @example
 * ```ts
 * Obj.fromKeys(["a", "b"] as const, k => k.toUpperCase()); // { a: "A", b: "B" }
 * ```
 * @category construction
 */
export function fromKeys<const K extends readonly PropertyKey[], V>(
  keys: K, make: (key: K[number]) => V,
): Record<RuntimeKey<KnownKeys<K>>, V> & Partial<Record<RuntimeKey<K[number]>, V>>;
export function fromKeys<K extends PropertyKey, V>(
  keys: Iterable<K>, make: (key: K) => V,
): Partial<Record<RuntimeKey<K>, V>>;
export function fromKeys<K extends PropertyKey, V>(keys: Iterable<K>, make: (key: K) => V): object {
  function* pairs() {
    for (const key of keys) yield [key, guard("Obj.fromKeys", () => make(key))] as const;
  }
  return Object.fromEntries(pairs());
}

/**
 * Copy only the requested own keys. Keys that are not own properties are skipped. Explicitly
 * requested non-enumerable keys are copied.
 *
 * @param v - The source object.
 * @param selected - The keys to keep.
 * @returns A new object with only the selected keys that exist.
 * @example
 * ```ts
 * Obj.pick({ id: 1, secret: "x" }, ["id"]); // { id: 1 }
 * ```
 * @category selection
 */
export const pick = <T extends object, K extends keyof T>(v: T, selected: readonly K[]): Pick<T, K> =>
  Object.fromEntries(selected.filter(key => has(v, key)).map(key => [key, v[key]])) as Pick<T, K>;

/**
 * Copy enumerable own properties except the listed keys. Excluded values are never read.
 *
 * @param v - The source object.
 * @param excluded - The keys to leave out.
 * @returns A new object without the excluded keys.
 * @example
 * ```ts
 * Obj.omit({ id: 1, password: "p", name: "Ada" }, ["password"]); // { id: 1, name: "Ada" }
 * ```
 * @category selection
 */
export const omit = <T extends object, K extends keyof T>(v: T, excluded: readonly K[]): Omit<T, K> => {
  const skip = new Set<PropertyKey>(excluded.map(key => typeof key === "number" ? String(key) : key));
  const kept = ownKeys(v).filter(key => !skip.has(key));
  return Object.fromEntries(kept.map(key => [key, v[key as keyof T]])) as Omit<T, K>;
};

/**
 * Shallow merge. Properties from `other` take precedence over those in `v`. Only top-level
 * properties are merged; nested objects are replaced, not combined.
 *
 * @param v - The base object.
 * @param other - The object whose properties win on conflict.
 * @returns A new object with both sets of properties.
 * @example
 * ```ts
 * Obj.merge({ a: 1, b: { x: 1 } }, { b: { y: 2 } }); // { a: 1, b: { y: 2 } }
 * ```
 * @category construction
 */
export const merge = <T extends object, U extends object>(v: T, other: U): Merge<T, U> =>
  ({ ...v, ...other } as Merge<T, U>);

/**
 * Add or replace one property on a shallow copy.
 *
 * @param v - The source object.
 * @param key - The property to set.
 * @param value - The new value.
 * @returns A new object with the property set.
 * @example
 * ```ts
 * Obj.set({ a: 1 }, "b", 2); // { a: 1, b: 2 }
 * ```
 * @category updates
 */
export const set = <T extends object, K extends PropertyKey, V>(
  v: T, key: K, value: V,
): Merge<T, Record<K, V>> =>
  ({ ...v, [key]: value } as Merge<T, Record<K, V>>);

/**
 * Remove one property from a shallow copy.
 *
 * @param v - The source object.
 * @param key - The property to remove.
 * @returns A new object without the key.
 * @example
 * ```ts
 * Obj.remove({ a: 1, b: 2 }, "a"); // { b: 2 }
 * ```
 * @category updates
 */
export const remove = <T extends object, K extends keyof T>(v: T, key: K) => omit(v, [key]);

/**
 * Transform an existing own property with a function. The callback runs only when the key exists.
 * A throw inside the callback is a defect (`Panic`).
 *
 * @param v - The source object.
 * @param key - The own property to transform.
 * @param transform - Receives the current value and returns the new one.
 * @returns `Ok` with the updated copy, or `Err` with a {@link MissingKeyError} when the key is absent.
 * @example
 * ```ts
 * Obj.update({ count: 1 }, "count", n => n + 1); // Ok({ count: 2 })
 * Obj.update({} as { count?: number }, "count", n => n); // Err(MissingKeyError)
 * ```
 * @category updates
 */
export const update = <T extends object, K extends keyof T, V>(
  v: T, key: K, transform: (value: T[K]) => V,
): Result.Ok<Merge<T, Record<K, V>>> | Result.Error<MissingKeyError> => {
  if (!has(v, key)) return missing(key);
  return Result.ok(set(v, key, guard("Obj.update", () => transform(v[key]))));
};

type Mapper<T, R> = (value: T[keyof T], key: Key<T>) => R;

// Define properties directly so arbitrary keys cannot invoke inherited setters.
const collect = <T extends object, R extends object>(
  v: T, what: string, visit: Mapper<T, Pair | undefined>,
): R => guard(what, () => {
  const out = {};
  for (const key of ownKeys(v)) {
    const pair = visit(v[key as keyof T], key);
    if (pair) Object.defineProperty(out, pair[0], {
      value: pair[1], enumerable: true, writable: true, configurable: true,
    });
  }
  return out as R;
});

/**
 * Transform each value and keep every key. The callback also receives the key.
 *
 * @param v - The source object.
 * @param transform - Maps `(value, key)` to a new value.
 * @returns A new object with the same keys and transformed values.
 * @example
 * ```ts
 * Obj.mapValues({ a: 2, b: 3 }, n => n * 2); // { a: 4, b: 6 }
 * ```
 * @category transformation
 */
export const mapValues = <T extends object, R>(v: T, transform: Mapper<T, R>) =>
  collect<T, { [K in keyof T]: R }>(v, "Obj.mapValues", (value, key) => [key, transform(value, key)]);

/**
 * Rename keys. When two keys map to the same name, the last one visited wins.
 *
 * @param v - The source object.
 * @param transform - Maps `(key, value)` to the new key.
 * @returns A new object with renamed keys.
 * @example
 * ```ts
 * Obj.mapKeys({ first_name: "Ada" }, k => k.replace(/_(\w)/g, (_, c) => c.toUpperCase()));
 * // { firstName: "Ada" }
 * ```
 * @category transformation
 */
export const mapKeys = <T extends object, K extends PropertyKey>(
  v: T, transform: (key: Key<T>, value: T[keyof T]) => K,
) => collect<T, Partial<Record<K, T[keyof T]>>>(v, "Obj.mapKeys", (value, key) => [transform(key, value), value]);

/**
 * Keep the entries for which the predicate returns `true`.
 *
 * @param v - The source object.
 * @param predicate - Called with `(value, key)`.
 * @returns A new object with the matching entries.
 * @example
 * ```ts
 * Obj.filter({ a: 1, b: 2, c: 3 }, n => n > 1); // { b: 2, c: 3 }
 * ```
 * @category transformation
 */
export const filter = <T extends object>(v: T, predicate: Mapper<T, boolean>) =>
  collect<T, Partial<T>>(v, "Obj.filter", (value, key) => predicate(value, key) ? [key, value] : undefined);

/**
 * Transform values and drop entries whose callback returns `undefined`. `null` is kept.
 *
 * @param v - The source object.
 * @param transform - Maps `(value, key)` to a new value, or `undefined` to drop the entry.
 * @returns A new object with the mapped entries.
 * @example
 * ```ts
 * Obj.filterMap({ a: "1", b: "x", c: "3" }, s => /^\d+$/.test(s) ? Number(s) : undefined);
 * // { a: 1, c: 3 }
 * ```
 * @category transformation
 */
export const filterMap = <T extends object, R>(v: T, transform: Mapper<T, R | undefined>) =>
  collect<T, Partial<Record<keyof T, R>>>(v, "Obj.filterMap", (value, key) => {
    const mapped = transform(value, key);
    return mapped === undefined ? undefined : [key, mapped];
  });

type Compact<T> = {
  [K in keyof T as null extends T[K] ? never : undefined extends T[K] ? never : K]: T[K]
} & {
  [K in keyof T as T[K] extends null | undefined ? never :
    null extends T[K] ? K : undefined extends T[K] ? K : never]?: NonNullable<T[K]>
};

/**
 * Drop `null` and `undefined` values. `false`, `0`, `""` and `NaN` are kept.
 *
 * @param v - The source object.
 * @returns A new object with only non-nullish values.
 * @example
 * ```ts
 * Obj.compact({ a: 0, b: null, c: "", d: undefined }); // { a: 0, c: "" }
 * ```
 * @category transformation
 */
export const compact = <T extends object>(v: T) =>
  collect<T, Compact<T>>(v, "Obj.compact", (value, key) => value == null ? undefined : [key, value]);
