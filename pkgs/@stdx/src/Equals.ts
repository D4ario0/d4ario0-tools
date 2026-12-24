/**
 * Compare values structurally. `Equals.equals` treats arrays, plain records and data classes as equal when
 * their contents are equal, including cyclic references; prototypes must match. Numbers use SameValueZero, so
 * `NaN` equals `NaN` and `0` equals `-0`. Other objects, such as `Date`, `Map` or class instances without the
 * protocol, compare by identity.
 *
 * A class can define its own equality with the `Equals.symbol` method, as `Data.Class` does. The rule that
 * goes with it: values that are equal must have equal `Hash` values.
 *
 * @example
 * ```ts
 * import { Equals } from "@d4ario0/stdx";
 *
 * Equals.equals({ ids: [1, 2] }, { ids: [1, 2] }); // true
 * ```
 *
 * @module
 */
import { keys, structural } from "./_internal/fields.ts";
import { isHash, type Hash } from "./Hash.ts";

/**
 * Protocol key for value equality. Equal values must also have the same hash.
 *
 * @category protocols
 */
export const symbol: unique symbol = /* @__PURE__ */ Symbol.for("@d4ario0/stdx/equals");

/**
 * Implement this protocol to compare instances of the same prototype by value.
 *
 * @category types
 */
export interface Equal extends Hash {
  /** Compare nested values with the supplied callback to preserve cycle detection. */
  [symbol](other: unknown, compare?: typeof equals): boolean;
}

/**
 * Check for a custom equality method.
 *
 * @category inspection
 */
export function isEqual(value: unknown): value is Equal {
  return isHash(value) && symbol in value &&
    typeof value[symbol] === "function";
}

/**
 * Compare own enumerable fields, including symbol keys, independently of insertion order.
 *
 * @category comparison
 */
export function fields(a: object, b: object, compare = equals): boolean {
  const names = keys(a);
  return names.length === keys(b).length && names.every(key =>
    Object.prototype.propertyIsEnumerable.call(b, key) &&
    compare(Reflect.get(a, key), Reflect.get(b, key))
  );
}

/**
 * Compare data classes, arrays and plain records by value, including cyclic references.
 * Prototypes must match. Other objects use identity unless they implement the protocol.
 * Numbers use SameValueZero semantics, so NaN equals NaN and both zeros compare equal.
 *
 * @example
 * ```ts
 * import { Equals } from "@d4ario0/stdx";
 * Equals.equals({ ids: [1, 2] }, { ids: [1, 2] }); // true
 * ```
 *
 * @category comparison
 */
export function equals(left: unknown, right: unknown): boolean {
  const seen = new WeakMap<object, WeakSet<object>>();
  function compare(a: unknown, b: unknown): boolean {
    if (a === b || Object.is(a, b)) return true;
    if (typeof a !== "object" || !a || typeof b !== "object" || !b) return false;
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    const matches = seen.get(a);
    if (matches?.has(b)) return true;
    if (matches) matches.add(b);
    else seen.set(a, new WeakSet([b]));

    if (isEqual(a)) return isEqual(b) && a[symbol](b, compare);
    if (isEqual(b) || !structural(a) || !structural(b)) return false;
    if (Array.isArray(a) && (!Array.isArray(b) || a.length !== b.length)) return false;
    return fields(a, b, compare);
  }
  return compare(left, right);
}
