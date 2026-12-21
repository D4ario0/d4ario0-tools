import { errorToJSON } from "./errors.ts";

/**
 * A defect outside the expected failure channel, such as a callback exception or a broken invariant.
 *
 * @category errors
 */
export class Panic extends Error {
  /** The native error name used in stack traces. */
  override readonly name = "Panic";
  /** The literal discriminant for a panic. */
  readonly _tag = "Panic";

  /**
   * Create a panic that retains the original thrown value.
   *
   * @param message - Description of the failed operation.
   * @param cause - The original thrown value or rejection reason.
   */
  constructor(message: string, cause: unknown) {
    super(message, { cause });
  }

  /** Return the tag, name, message, stack and the serialized cause chain for `JSON.stringify`. */
  toJSON(): Record<string, unknown> {
    return errorToJSON(this);
  }

  /** Narrow an unknown value to a {@link Panic} with an instance check. */
  static is(value: unknown): value is Panic {
    return value instanceof Panic;
  }
}

/**
 * Standalone form of {@link Panic.is} for use in catch blocks and predicates.
 *
 * @category inspection
 */
export const isPanic = /* @__PURE__ */ (() => Panic.is)();
