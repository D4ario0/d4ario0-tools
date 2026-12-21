/**
 * Value-equal data classes. Extend `Data.Class` with a readonly payload and two instances with the same
 * fields are equal under `Equals` and produce the same `Hash`, so you can compare and hash records by value.
 *
 * Fields are shallowly immutable: assigning to one throws, but a nested array or record keeps its
 * original reference. Instances compare only when they share a prototype, so `new A({ id: 1 })` never
 * equals `new B({ id: 1 })`. Use `TaggedClass` when you need a discriminant to `match` on.
 *
 * @example
 * ```ts
 * import { Data, Equals } from "@d4ario0/stdx";
 *
 * class User extends Data.Class<{ id: number; name: string }> {}
 *
 * const a = new User({ id: 1, name: "Ada" });
 * Equals.equals(a, new User({ id: 1, name: "Ada" })); // true
 * User.is(a); // true
 * ```
 *
 * @module
 */
import * as Equal from "../Equals.ts";
import * as Hash from "../Hash.ts";
import { defineFields, type Args } from "../_internal/fields.ts";

/** Shared implementation of the equality and hashing protocols for data classes. */
export class Value implements Equal.Equal {
  constructor(props?: object) {
    defineFields(this, props);
  }

  /** Narrow an unknown value to an instance of the receiving class. */
  static is<T extends Value>(this: abstract new (...args: never[]) => T, value: unknown): value is T {
    return value instanceof this;
  }

  /** Compare instances with the same prototype by their own enumerable fields. */
  [Equal.symbol](other: unknown, compare = Equal.equals): boolean {
    return other instanceof Value && Object.getPrototypeOf(this) === Object.getPrototypeOf(other)
      && Equal.fields(this, other, compare);
  }

  /** Hash the same fields used for equality. */
  [Hash.symbol](visit = Hash.hash): number {
    return Hash.fields(this, visit);
  }
}

/**
 * Extend this class with a readonly payload. Fields are shallowly immutable.
 * Nested arrays and records retain their original references.
 *
 * @throws `TypeError` when constructing an instance with a reserved payload field.
 *
 * @example
 * ```ts
 * import { Data, Equals } from "@d4ario0/stdx";
 * class User extends Data.Class<{ id: number }> {}
 * Equals.equals(new User({ id: 1 }), new User({ id: 1 })); // true
 * ```
 *
 * @category construction
 */
export const Class = Value as {
  new <P extends object = {}>(...args: Args<P>): Value & Readonly<P>;
  is: typeof Value.is;
};
