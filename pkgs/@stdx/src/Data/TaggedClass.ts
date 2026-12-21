/**
 * Data classes with a literal `_tag` and exhaustive matching, for modelling a value that is one of several
 * variants. `Data.TaggedClass("Added")` creates a class whose instances carry `_tag: "Added"`; a union of
 * such classes is a discriminated union you take apart with `match`, which requires one handler per tag.
 *
 * The tag and the `match` method are reserved, so a payload field with either name throws a `TypeError`.
 * Instances are value-equal like `Data.Class`. For errors use `TaggedError`, which adds a message and a
 * stack.
 *
 * @example
 * ```ts
 * import { Data } from "@d4ario0/stdx";
 *
 * class Added extends Data.TaggedClass("Added")<{ id: number }> {}
 * class Cleared extends Data.TaggedClass("Cleared") {}
 *
 * const describe = (event: Added | Cleared) =>
 *   event.match({ Added: e => `added ${e.id}`, Cleared: () => "empty" });
 *
 * describe(new Added({ id: 3 })); // "added 3"
 * ```
 *
 * @module
 */
import { Value } from "./Class.ts";
import { match, type Tagged, type Handlers, type Output } from "../_internal/match.ts";
import { defineFields, type Args } from "../_internal/fields.ts";

class TaggedValue<Tag extends string> extends Value {
  /** The literal name of this variant. */
  declare readonly _tag: Tag;

  constructor(tag: Tag, props?: object) {
    super();
    Object.defineProperty(this, "_tag", { value: tag, enumerable: true, writable: false, configurable: false });
    if (props) defineFields(this, props);
  }

  /**
   * Select the handler for this tag. The handler map must cover every variant.
   * @throws `Panic` if the handler throws synchronously or the tag has no handler.
   */
  match<E extends Tagged, H extends Handlers<E>>(this: E, handlers: H): Output<H> {
    return match(this, handlers);
  }
}

/**
 * Constructor for a discriminated data class. The tag and match method are reserved.
 *
 * @category types
 */
export interface TaggedClassConstructor<Tag extends string> {
  /** Supply the fields for this variant. */
  new <P extends object & { [K in keyof P]: K extends keyof TaggedValue<Tag> ? never : unknown } = {}>(
    ...args: Args<P>
  ): TaggedValue<Tag> & Readonly<P>;
  /** Check whether a value is an instance of this class. */
  is: typeof Value.is;
}

/**
 * Create a data class with a literal discriminant and exhaustive matching.
 *
 * @throws The returned constructor throws `TypeError` if a payload field conflicts with a reserved property.
 *
 * @example
 * ```ts
 * import { Data } from "@d4ario0/stdx";
 * class Added extends Data.TaggedClass("Added")<{ id: number }> {}
 * class Cleared extends Data.TaggedClass("Cleared") {}
 * function describe(event: Added | Cleared) {
 *   return event.match({ Added: e => String(e.id), Cleared: () => "empty" });
 * }
 * ```
 *
 * @category construction
 */
export function TaggedClass<Tag extends string>(tag: Tag): TaggedClassConstructor<Tag> {
  return class extends TaggedValue<Tag> {
    constructor(props?: object) {
      super(tag, props);
    }
  } as TaggedClassConstructor<Tag>;
}
