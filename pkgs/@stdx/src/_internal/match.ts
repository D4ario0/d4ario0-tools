// Exhaustive `_tag` dispatch shared by TaggedClass and TaggedError. Internal until a public Match module exists.
import { Panic } from "./panic.ts";

/**
 * A value discriminated by a string tag.
 *
 * @category types
 */
export type Tagged = { readonly _tag: string };
/**
 * Exhaustive handlers with a narrowed argument per tag.
 *
 * @category types
 */
export type Handlers<E extends Tagged> = {
  [K in E["_tag"]]: (error: Extract<E, { _tag: K }>) => unknown;
};
type HandlerMap = Record<string, (error: never) => unknown>;
type Input<H extends HandlerMap> = {
  [K in keyof H]: { readonly _tag: K } & (Parameters<H[K]> extends []
    ? unknown
    : Parameters<H[K]>[0]);
}[keyof H];
/**
 * Union of all handler return types.
 *
 * @category types
 */
export type Output<H> = H[keyof H] extends (...args: never[]) => infer R ? R : never;

function dispatch(error: Tagged, handlers: HandlerMap) {
  try {
    if (!Object.hasOwn(handlers, error._tag)) {
      throw new TypeError(`Missing handler for ${error._tag}`);
    }
    // The public signatures correlate each key with its handler's argument.
    return handlers[error._tag]!(error as never);
  } catch (cause) {
    throw new Panic(`Handler for ${error._tag} failed`, cause);
  }
}

/**
 * Dispatch a tagged value to the handler named by its `_tag`.
 * Plain objects work as well as tagged classes and errors.
 *
 * @param error - The value to match.
 * @param handlers - One handler for every possible tag in the union.
 * @returns The selected handler's return value.
 * @throws {@link Panic} if the handler throws synchronously or the tag has no handler.
 *
 * @category matching
 */
export function match<E extends Tagged, H extends Handlers<E>>(
  error: E,
  handlers: H,
): Output<H>;
/**
 * Build a reusable matcher from typed handlers. Each handler's parameter
 * determines which payload fields callers must provide.
 * @throws The returned matcher throws `Panic` if a handler throws synchronously or a tag has no handler.
 */
export function match<H extends HandlerMap>(handlers: H): (error: Input<H>) => Output<H>;
/**
 * Build an exhaustive matcher with an explicit error union and return type.
 *
 * @typeParam E - The union of tagged values the matcher accepts.
 * @typeParam R - The return type required of every handler.
 * @throws The returned matcher throws `Panic` if a handler throws synchronously or a tag has no handler.
 */
export function match<E extends Tagged, R>(handlers: {
  [K in E["_tag"]]: (error: Extract<E, { _tag: K }>) => R;
}): (error: E) => R;
export function match(first: Tagged | HandlerMap, handlers?: HandlerMap): unknown {
  if (handlers) return dispatch(first as Tagged, handlers);
  return (error: Tagged) => dispatch(error, first as HandlerMap);
}

