/**
 * Declare a tagged union once and get a constructor per variant, a type guard and exhaustive
 * matching. Variants are frozen plain records, so `Equals.equals` and `Hash.hash` compare them
 * structurally.
 *
 * @example
 * ```ts
 * import { Data } from "@d4ario0/stdx";
 *
 * type Shape = Data.TaggedEnum<{
 *   Circle: { radius: number };
 *   Square: { side: number };
 *   Empty: {};
 * }>;
 * const Shape = Data.taggedEnum<Shape>();
 *
 * const area = Shape.$match({
 *   Circle: ({ radius }) => Math.PI * radius ** 2,
 *   Square: ({ side }) => side ** 2,
 *   Empty: () => 0,
 * });
 * area(Shape.Square({ side: 3 })); // 9
 * Shape.$is("Empty")(Shape.Empty()); // true
 * ```
 * @module
 */
import type { Args } from "../_internal/fields.ts";
import { match, type Handlers, type Output } from "../_internal/match.ts";

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/**
 * Build a union of readonly `{ _tag, ...fields }` records from a map of variant names to fields.
 * A variant's fields must not include `_tag`.
 *
 * @category types
 */
export type TaggedEnum<A extends Record<string, Record<string, unknown>> & UntaggedChildren<A>> = {
  readonly [K in keyof A & string]: Simplify<{ readonly _tag: K } & { readonly [P in keyof A[K]]: A[K][P] }>;
}[keyof A & string];

type UntaggedChildren<A> = { readonly [K in keyof A]: A[K] extends { readonly _tag: unknown } ? never : unknown };

type AnyEnum = { readonly _tag: string };
type Variant<E extends AnyEnum, K extends E["_tag"]> = Extract<E, { readonly _tag: K }>;
type Fields<E extends AnyEnum, K extends E["_tag"]> = Simplify<Omit<Variant<E, K>, "_tag">>;

/**
 * Constructors for every variant of `E`, plus `$is` and `$match`.
 *
 * @category types
 */
export type Constructors<E extends AnyEnum> = {
  readonly [K in E["_tag"]]: (...args: Args<Fields<E, K>>) => Variant<E, K>;
} & {
  /** Build a type guard for one variant. */
  readonly $is: <K extends E["_tag"]>(tag: K) => (value: unknown) => value is Variant<E, K>;
  /**
   * Dispatch to the handler for a value's tag. Pass the value first to match now, or only the
   * handlers to get a reusable function. Every variant needs a handler.
   *
   * @throws `Panic` if a handler throws.
   */
  readonly $match: {
    <H extends Handlers<E>>(value: E, handlers: H): Output<H>;
    <H extends Handlers<E>>(handlers: H): (value: E) => Output<H>;
  };
};

const isTagged = (value: unknown): value is AnyEnum =>
  typeof value === "object" && value !== null && typeof (value as AnyEnum)._tag === "string";

/**
 * Create constructors for a {@link TaggedEnum}. Constructors are created on first access, so
 * there is no runtime list of variants to keep in sync with the type.
 *
 * @throws The returned constructors throw `TypeError` if the fields include `_tag`.
 *
 * @category construction
 */
export function taggedEnum<E extends AnyEnum>(): Constructors<E> {
  const cache = new Map<string, (props?: object) => AnyEnum>();
  const $is = (tag: string) => (value: unknown) => isTagged(value) && value._tag === tag;
  const $match = (first: unknown, handlers?: object): unknown =>
    handlers
      ? match(first as AnyEnum, handlers as never)
      : (value: AnyEnum) => match(value, first as never);
  return new Proxy({} as Constructors<E>, {
    get(_target, key) {
      if (key === "$is") return $is;
      if (key === "$match") return $match;
      if (typeof key !== "string") return undefined;
      let make = cache.get(key);
      if (!make) {
        make = (props?: object) => {
          if (props && Object.hasOwn(props, "_tag")) throw new TypeError("Reserved property: _tag");
          return Object.freeze({ _tag: key, ...props });
        };
        cache.set(key, make);
      }
      return make;
    },
  });
}
