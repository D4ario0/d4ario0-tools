/**
 * Build named thunks that run their initializer on the first call and return the same
 * value afterwards. Use one to construct a service, client or connection on demand.
 *
 * Each thunk caches its own value, so two thunks with the same id do not share it. A
 * synchronous throw leaves the thunk uninitialized and the next call runs the initializer
 * again. A returned promise is cached even if it later rejects.
 *
 * @example
 * ```ts
 * import { Thunk } from "@d4ario0/stdx";
 *
 * const db = Thunk.make("db", () => ({ url: "postgres://localhost" }));
 * db() === db(); // true: the initializer ran once, on the first call
 * db.id;         // "db"
 * ```
 * @module
 */

/**
 * A named function that returns the value its initializer produced on the first call.
 *
 * @category types
 */
export type Thunk<T> = {
  (): T;
  /** The name given at construction, for diagnostics and lookups. */
  readonly id: string;
};

/**
 * Create a thunk that runs `init` on the first call and caches its result, including
 * `undefined`.
 *
 * @param id - A name for the thunk. It is not used to share values between thunks.
 * @param init - Runs at most once after it returns. If it throws, the next call runs it again.
 * @returns A callable {@link Thunk}. A promise returned by `init` is cached as is, so a
 * rejection stays cached.
 *
 * @category construction
 */
export const make = <T>(id: string, init: () => T): Thunk<T> => {
  let initialized = false;
  let value: T;

  const get = () => {
    if (!initialized) {
      value = init();
      initialized = true;
    }
    return value;
  };

  return Object.assign(get, { id });
};
