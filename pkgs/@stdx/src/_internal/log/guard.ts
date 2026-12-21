/**
 * Defect boundary for user callbacks, matching the `@d4ario0/stdx` rule: a callback that throws (or
 * rejects) is a bug, not an expected failure, so it becomes a `Panic` with the original error as
 * `cause`. A `Panic` that is already in flight is passed through, not wrapped again.
 *
 * @internal
 * @module
 */

import { isPanic, Panic } from "../panic.ts";

const rethrow = (cause: unknown, what: string): never => {
  if (isPanic(cause)) throw cause;
  throw new Panic(`${what} threw`, cause);
};

/** Run `fn`; a throw becomes a `Panic`. */
export const guard = <T>(what: string, fn: () => T): T => {
  try {
    return fn();
  } catch (cause) {
    return rethrow(cause, what);
  }
};

/** Run `fn` and await it; a throw or rejection becomes a `Panic`. */
export const guardAsync = async <T>(what: string, fn: () => T | Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (cause) {
    return rethrow(cause, what);
  }
};
