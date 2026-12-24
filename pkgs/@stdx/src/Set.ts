/**
 * Test membership, update sets and compute unions, intersections and differences
 * without mutating the input.
 *
 * Use the functions on a native `Set`, or chain methods on an {@link ImmutableSet}
 * built with {@link of} or {@link from}. {@link add}, {@link remove} and
 * {@link toggle} preserve the input's kind.
 *
 * Membership uses native `Set` equality (SameValueZero): objects match by identity, not by
 * contents, and `NaN` matches itself. Members iterate in insertion order, and algebra keeps the
 * left-hand set's order first. Callbacks that throw become a `Panic`.
 *
 * `Set` shadows the global constructor. When you need both, import it under another name:
 * `import { Set as Sets } from "@d4ario0/stdx"`.
 *
 * @example
 * ```ts
 * import { Set } from "@d4ario0/stdx";
 *
 * const granted = Set.of("read", "write");
 * const effective = granted.add("admin").difference(Set.of("write"));
 *
 * effective.toArray();          // ["read", "admin"]
 * effective.has("write");       // false
 * granted.isSubset(Set.of("read", "write", "admin")); // true
 * ```
 * @module
 */
import * as Equal from "./Equals.ts";
import * as Hash from "./Hash.ts";
import { guard } from "./_internal/guard.ts";
import type { Result } from "./Result.ts";
import * as Iter from "./Stream/Iter.ts";

// ESNext ReadonlySet algebra returns mutable native sets. The fluent version
// returns immutable collections, so operations accept the shared read surface.
type Input<A> = Pick<ReadonlySet<A>, "size" | "has" | "values" | typeof Symbol.iterator>;

/**
 * A frozen, chainable set. Create one with {@link of}, {@link from} or {@link empty}.
 *
 * Every method mirrors the module function of the same name and returns an `ImmutableSet`, so
 * you can chain updates and algebra. It is iterable and has `size`, `has`, `keys`, `values`,
 * `entries` and `forEach` like a native set, but `instanceof Set` is false and it does not
 * satisfy TypeScript's ESNext `ReadonlySet` interface. Call `toSet()` when an API needs a native
 * set, or `toArray()` for an array.
 *
 * Immutability is shallow: members keep their original references.
 *
 * @example
 * ```ts
 * const names = Set.of("Ada", "Lin")
 *   .map(name => name.toUpperCase())
 *   .add("GRACE");
 *
 * names.toArray(); // ["ADA", "LIN", "GRACE"]
 * ```
 * @category types
 */
export class ImmutableSet<A> implements Iterable<A> {
  readonly #data: ReadonlySet<A>;
  private constructor(data: ReadonlySet<A>) {
    this.#data = data;
    Object.freeze(this);
  }
  /** Snapshot the members of an iterable. Prefer the module's {@link from}. */
  static from<A>(items: Iterable<A>): ImmutableSet<A> {
    return new ImmutableSet(new Set(items));
  }
  /** Number of members. */
  get size() {
    return this.#data.size;
  }
  [Equal.symbol](other: unknown): boolean {
    return other instanceof ImmutableSet && this.size === other.size && this.isSubset(other);
  }
  [Hash.symbol](visit: typeof Hash.hash = Hash.hash): number {
    let result = this.size;
    for (const item of this.#data) result = (result + visit(item)) | 0;
    return result;
  }

  [Symbol.iterator]() {
    return this.#data[Symbol.iterator]();
  }
  /** Iterate members in insertion order. */
  values() {
    return this.#data.values();
  }
  /** Same as `values()`, as on a native set. */
  keys() {
    return this.#data.keys();
  }
  /** Iterate `[member, member]` pairs, as on a native set. */
  entries() {
    return this.#data.entries();
  }
  /** Visit each member, like `Set.prototype.forEach`. A throwing callback becomes a `Panic`. */
  forEach(fn: (value: A, key: A, set: ImmutableSet<A>) => void, thisArg?: unknown) {
    guard("Set.forEach", () => {
      for (const value of this) fn.call(thisArg, value, value, this);
    });
  }
  /** Whether the set has no members. */
  isEmpty() {
    return isEmpty(this.#data);
  }
  /** Whether the value is a member. */
  has(value: A) {
    return has(this.#data, value);
  }
  private updated(data: ReadonlySet<A>): ImmutableSet<A> {
    return data === this.#data ? this : new ImmutableSet(data);
  }
  /** Add a member at the end. Returns this set when the value is already a member. See {@link add}. */
  add(value: A) {
    return this.updated(add(this.#data, value));
  }
  /** Remove a member. Returns this set when the value is not a member. See {@link remove}. */
  remove(value: A) {
    return this.updated(remove(this.#data, value));
  }
  /** Remove the value if it is a member, otherwise add it. See {@link toggle}. */
  toggle(value: A) {
    return this.updated(toggle(this.#data, value));
  }
  /** Members of either set. See {@link union}. */
  union<B>(other: Input<B>) {
    return new ImmutableSet(union(this.#data, other));
  }
  /** Members of both sets, in this set's order. See {@link intersection}. */
  intersection(other: Input<unknown>) {
    return new ImmutableSet(intersection(this.#data, other));
  }
  /** Members of this set that are not in `other`. See {@link difference}. */
  difference(other: Input<unknown>) {
    return new ImmutableSet(difference(this.#data, other));
  }
  /** Members of exactly one of the two sets. See {@link symmetricDifference}. */
  symmetricDifference<B>(other: Input<B>) {
    return new ImmutableSet(symmetricDifference(this.#data, other));
  }
  /** Whether every member of this set is in `other`. See {@link isSubset}. */
  isSubset(other: Input<unknown>) {
    return isSubset(this.#data, other);
  }
  /** Whether this set contains every member of `other`. See {@link isSuperset}. */
  isSuperset(other: Input<unknown>) {
    return isSuperset(this.#data, other);
  }
  /** Whether the two sets share no members. See {@link isDisjoint}. */
  isDisjoint(other: Input<unknown>) {
    return isDisjoint(this.#data, other);
  }
  /** Whether both sets have the same members, in any order. See {@link equals}. */
  equals(other: Input<unknown>) {
    return equals(this.#data, other);
  }
  /** Transform each member. Results that collide are kept once. See {@link map}. */
  map<B>(fn: (value: A) => B) {
    return new ImmutableSet(map(this.#data, fn));
  }
  /** Replace each member with zero or more values, kept once each. See {@link flatMap}. */
  flatMap<B>(fn: (value: A) => Iterable<B>) {
    return new ImmutableSet(flatMap(this.#data, fn));
  }
  /** Keep members that pass the predicate. A type guard narrows the member type. See {@link filter}. */
  filter<B extends A>(fn: (value: A) => value is B): ImmutableSet<B>;
  filter(fn: (value: A) => boolean): ImmutableSet<A>;
  filter(fn: (value: A) => boolean) {
    return new ImmutableSet(filter(this.#data, fn));
  }
  /** Keep the distinct `Ok` values of a fallible transform. See {@link filterMap}. */
  filterMap<B, E>(fn: (value: A) => Result<B, E>) {
    return new ImmutableSet(filterMap(this.#data, fn));
  }
  /** Fold members into one value, in insertion order. See {@link reduce}. */
  reduce<B>(initial: B, fn: (acc: B, value: A) => B) {
    return reduce(this.#data, initial, fn);
  }
  /** Copy the members into a new array, in insertion order. */
  toArray() {
    return toArray(this.#data);
  }
  /** Copy the members into an independent, mutable native `Set`. */
  toSet() {
    return new Set(this.#data);
  }
}

/**
 * Create an empty set. Give the member type, since there are no members to infer it from.
 *
 * @example
 * ```ts
 * Set.empty<string>().add("a").toArray(); // ["a"]
 * ```
 * @category construction
 */
export const empty = <A = never>(): ImmutableSet<A> => ImmutableSet.from<A>([]);

/**
 * Create a set from the arguments. Repeated values are kept once, at their first position.
 *
 * @example
 * ```ts
 * Set.of("docs", "api", "docs").toArray(); // ["docs", "api"]
 * ```
 * @category construction
 */
export function of<A = never>(...items: A[]): ImmutableSet<A>;
export function of<T extends unknown[]>(...items: T): ImmutableSet<T[number]>;
export function of(...items: unknown[]): ImmutableSet<unknown> {
  return from(items);
}

/**
 * Snapshot any iterable, such as an array, a native `Set` or a generator. Repeated values are
 * kept once, at their first position. Later changes to the source don't affect the result.
 *
 * @example
 * ```ts
 * const tags = Set.from(["b", "a", "b"]);
 * tags.toArray(); // ["b", "a"]
 * ```
 * @category construction
 */
export const from = <A>(items: Iterable<A>): ImmutableSet<A> => ImmutableSet.from(items);

/**
 * Same as {@link from}.
 * @deprecated Use {@link from}.
 * @category construction
 */
export const fromIterable = from;

/**
 * Iterate members in insertion order.
 * @category inspection
 */
export const values = <A>(v: Input<A>) => v.values();

/**
 * Copy the members into a new array, in insertion order.
 * @category conversion
 */
export const toArray = <A>(v: Input<A>): A[] => Array.from(v);

/**
 * Number of members.
 * @category inspection
 */
export const size = <A>(v: Input<A>): number => v.size;

/**
 * Whether the set has no members.
 * @category inspection
 */
export const isEmpty = <A>(v: Input<A>): boolean => v.size === 0;

/**
 * Whether the value is a member. Objects are members only by identity.
 *
 * @example
 * ```ts
 * const point = { x: 1 };
 * const points = Set.of(point);
 * Set.has(points, point);    // true
 * Set.has(points, { x: 1 }); // false: a different object
 * ```
 * @category inspection
 */
export const has = <A>(v: Input<A>, value: A): boolean => v.has(value);

/**
 * Add a member at the end. When the value is already a member, the input set is returned
 * unchanged. A native set gives back a native set, and an {@link ImmutableSet} gives back an
 * `ImmutableSet`.
 *
 * @example
 * ```ts
 * const tags = new globalThis.Set(["a"]);
 * Set.add(tags, "b");          // a new Set {"a", "b"}
 * Set.add(tags, "a") === tags; // true
 * ```
 * @category updates
 */
export function add<A>(v: ImmutableSet<A>, value: A): ImmutableSet<A>;
export function add<A>(v: ReadonlySet<A>, value: A): ReadonlySet<A>;
export function add<A>(v: ReadonlySet<A> | ImmutableSet<A>, value: A): ReadonlySet<A> | ImmutableSet<A> {
  if (v instanceof ImmutableSet) return v.add(value);
  return v.has(value) ? v : new Set(v).add(value);
}

/**
 * Remove a member. When the value is not a member, the input set is returned unchanged. The
 * result has the same kind as the input.
 * @category updates
 */
export function remove<A>(v: ImmutableSet<A>, value: A): ImmutableSet<A>;
export function remove<A>(v: ReadonlySet<A>, value: A): ReadonlySet<A>;
export function remove<A>(v: ReadonlySet<A> | ImmutableSet<A>, value: A): ReadonlySet<A> | ImmutableSet<A> {
  if (v instanceof ImmutableSet) return v.remove(value);
  if (!v.has(value)) return v;
  const out = new Set(v);
  out.delete(value);
  return out;
}

/**
 * Remove the value if it is a member, otherwise add it at the end. Handy for checkbox and
 * selection state. The result has the same kind as the input.
 *
 * @example
 * ```ts
 * const selected = Set.of("row-1", "row-2");
 * selected.toggle("row-2").toggle("row-3").toArray(); // ["row-1", "row-3"]
 * ```
 * @category updates
 */
export function toggle<A>(v: ImmutableSet<A>, value: A): ImmutableSet<A>;
export function toggle<A>(v: ReadonlySet<A>, value: A): ReadonlySet<A>;
export function toggle<A>(v: ReadonlySet<A> | ImmutableSet<A>, value: A): ReadonlySet<A> | ImmutableSet<A> {
  if (v instanceof ImmutableSet) return v.toggle(value);
  return v.has(value) ? remove(v, value) : add(v, value);
}

/**
 * Members of either set: all of `v`, then the members of `other` that `v` lacks.
 *
 * @example
 * ```ts
 * Set.of(1, 2).union(Set.of(2, 3)).toArray(); // [1, 2, 3]
 * ```
 * @category algebra
 */
export function union<A, B>(v: Input<A>, other: Input<B>): ReadonlySet<A | B> {
  const out = new Set<A | B>(v);
  for (const value of other) out.add(value);
  return out;
}

/**
 * Members of both sets, in the order of `v`.
 *
 * @example
 * ```ts
 * Set.of(3, 1, 2).intersection(Set.of(1, 3)).toArray(); // [3, 1]
 * ```
 * @category algebra
 */
export const intersection = <A>(v: Input<A>, other: Input<unknown>): ReadonlySet<A> =>
  filter(v, (value) => other.has(value));

/**
 * Members of `v` that are not in `other`.
 *
 * @example
 * ```ts
 * Set.of(1, 2, 3).difference(Set.of(2)).toArray(); // [1, 3]
 * ```
 * @category algebra
 */
export const difference = <A>(v: Input<A>, other: Input<unknown>): ReadonlySet<A> =>
  filter(v, (value) => !other.has(value));

/**
 * Members of exactly one of the two sets. Members only in `v` come first, then members only in
 * `other`.
 *
 * @example
 * ```ts
 * Set.of(1, 2, 3).symmetricDifference(Set.of(3, 4)).toArray(); // [1, 2, 4]
 * ```
 * @category algebra
 */
export function symmetricDifference<A, B>(v: Input<A>, other: Input<B>): ReadonlySet<A | B> {
  const out = new Set<A | B>(v);
  for (const value of other) if (!out.delete(value)) out.add(value);
  return out;
}

/**
 * Whether every member of `v` is also in `other`. An empty set is a subset of every set.
 *
 * @example
 * ```ts
 * const required = Set.of("read");
 * required.isSubset(Set.of("read", "write")); // true
 * ```
 * @category comparison
 */
export function isSubset(v: Input<unknown>, other: Input<unknown>): boolean {
  if (v.size > other.size) return false;
  for (const value of v) if (!other.has(value)) return false;
  return true;
}

/**
 * Whether `v` contains every member of `other`.
 *
 * @example
 * ```ts
 * const granted = Set.of("read", "write", "admin");
 * granted.isSuperset(Set.of("read", "write")); // true
 * ```
 * @category comparison
 */
export const isSuperset = (v: Input<unknown>, other: Input<unknown>): boolean => isSubset(other, v);

/**
 * Whether the two sets share no members. Scans the smaller set.
 *
 * @example
 * ```ts
 * Set.of("a", "b").isDisjoint(Set.of("c")); // true
 * ```
 * @category comparison
 */
export function isDisjoint(v: Input<unknown>, other: Input<unknown>): boolean {
  if (v.size > other.size) return isDisjoint(other, v);
  for (const value of v) if (other.has(value)) return false;
  return true;
}

/**
 * Whether both sets have exactly the same members. Insertion order is ignored.
 *
 * @example
 * ```ts
 * Set.of(1, 2).equals(Set.of(2, 1)); // true
 * ```
 * @category comparison
 */
export const equals = (v: Input<unknown>, other: Input<unknown>): boolean =>
  v.size === other.size && isSubset(v, other);

/**
 * Transform each member. Results that are equal collapse into one member, so the result can be
 * smaller than the input.
 *
 * @example
 * ```ts
 * Set.of("Ada", "ada", "Lin").map(name => name.toLowerCase()).toArray(); // ["ada", "lin"]
 * ```
 * @category transformation
 */
export function map<A, B>(v: Input<A>, fn: (value: A) => B): ReadonlySet<B> {
  return guard("Set.map", () => {
    const out = new Set<B>();
    for (const value of v) out.add(fn(value));
    return out;
  });
}

/**
 * Replace each member with the values of an iterable, keeping each resulting value once.
 *
 * @example
 * ```ts
 * const roles = Set.of("editor", "viewer");
 * const can: Record<string, string[]> = { editor: ["read", "write"], viewer: ["read"] };
 * roles.flatMap(role => can[role]).toArray(); // ["read", "write"]
 * ```
 * @category transformation
 */
export function flatMap<A, B>(v: Input<A>, fn: (value: A) => Iterable<B>): ReadonlySet<B> {
  return guard("Set.flatMap", () => {
    const out = new Set<B>();
    for (const value of v) for (const item of fn(value)) out.add(item);
    return out;
  });
}

/**
 * Keep the members that pass the predicate. With a type guard, the result has the narrowed
 * member type.
 *
 * @example
 * ```ts
 * Set.of(1, 2, 3, 4).filter(n => n % 2 === 0).toArray(); // [2, 4]
 * ```
 * @category transformation
 */
export function filter<A, B extends A>(v: Input<A>, fn: (value: A) => value is B): ReadonlySet<B>;
export function filter<A>(v: Input<A>, fn: (value: A) => boolean): ReadonlySet<A>;
export function filter<A>(v: Input<A>, fn: (value: A) => boolean): ReadonlySet<A> {
  return guard("Set.filter", () => {
    const out = new Set<A>();
    for (const value of v) if (fn(value)) out.add(value);
    return out;
  });
}

/**
 * Run a fallible transform on every member and keep the distinct `Ok` values. Members whose
 * result is `Err` are dropped.
 *
 * @example
 * ```ts
 * import { Set } from "@d4ario0/stdx";
 * import { Num } from "@d4ario0/stdx";
 *
 * Set.of("1", "x", "01", "2").filterMap(Num.parseInteger).toArray(); // [1, 2]
 * ```
 * @category transformation
 */
export const filterMap = <A, B, E>(v: Input<A>, fn: (value: A) => Result<B, E>): ReadonlySet<B> =>
  new Set(Iter.filterMap(v, (value) => fn(value)));

/**
 * Fold the members into one value, in insertion order.
 *
 * @example
 * ```ts
 * Set.of(1, 2, 3).reduce(0, (sum, n) => sum + n); // 6
 * ```
 * @category transformation
 */
export function reduce<A, B>(v: Input<A>, initial: B, fn: (acc: B, value: A) => B): B {
  return guard("Set.reduce", () => {
    let acc = initial;
    for (const value of v) acc = fn(acc, value);
    return acc;
  });
}

/**
 * Same as {@link of}.
 * @deprecated Use {@link of}.
 * @category construction
 */
export const make = of;
