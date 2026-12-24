/**
 * Coordinate asynchronous work with a value that can be completed once. Multiple
 * callers can await the same success or error. Use `poll` to inspect the outcome
 * without waiting, or `isDone` to check whether it has completed.
 *
 * @example
 * ```ts
 * import { Deferred } from "@d4ario0/stdx";
 *
 * const ready = new Deferred<string>();
 * ready.succeed("ready");
 * const result = await ready.await(); // Ok("ready")
 * ```
 * @module
 */
import { AsyncResult, Result } from "../Result.ts";

const brand = /* @__PURE__ */ Symbol("Deferred");

/**
 * A one-shot result that can be completed exactly once. The methods and the module functions do the same.
 *
 * @example
 * ```ts
 * import { Deferred } from "@d4ario0/stdx/deferred";
 *
 * const ready = new Deferred<string>();
 * ready.succeed("ready");
 * const result = await ready.await(); // Ok("ready")
 * ```
 *
 * @category types
 */
export class Deferred<A, E = never> {
  declare readonly [brand]: (value: A, error: E) => [A, E];
  #result?: Result<A, E>;
  #resolve!: (result: Result<A, E>) => void;
  readonly #completion = new AsyncResult<A, E>(resolve => {
    this.#resolve = resolve;
  });

  /** Check whether completion has occurred. */
  isDone(): boolean {
    return this.#result !== undefined;
  }

  /** Complete with a result, returning false if already completed. */
  complete(result: Result<A, E>): boolean {
    if (this.#result !== undefined) return false;
    this.#result = result;
    this.#resolve(result);
    return true;
  }

  /** Complete successfully, returning false if already completed. */
  succeed(value: A): boolean {
    return this.complete(Result.ok(value) as Result<A, E>);
  }

  /** Complete with an error, returning false if already completed. */
  fail(error: E): boolean {
    return this.complete(Result.error(error) as Result<A, E>);
  }

  /** Return the completed result, or undefined if still pending. */
  poll(): Result<A, E> | undefined {
    return this.#result;
  }

  /** Wait for the shared result, or receive it immediately if already completed. */
  await(): AsyncResult<A, E> {
    return this.#completion;
  }
}

/**
 * Create an incomplete deferred value.
 *
 * @category construction
 */
export const make = <A, E = never>(): Deferred<A, E> => new Deferred<A, E>();

/**
 * Test whether a value is a deferred.
 *
 * @category inspection
 */
export function isDeferred<A, E>(v: Deferred<A, E>): v is Deferred<A, E>;
export function isDeferred(v: unknown): v is Deferred<unknown, unknown>;
export function isDeferred(v: unknown): boolean {
  return v instanceof Deferred;
}

/**
 * Complete with a result, returning false if already completed.
 *
 * @category updates
 */
export function complete<A, E>(v: Deferred<A, E>, result: NoInfer<Result<A, E>>): boolean {
  return v.complete(result);
}

/**
 * Complete successfully, returning false if already completed.
 *
 * @category updates
 */
export const succeed = <A, E>(v: Deferred<A, E>, value: NoInfer<A>) =>
  v.succeed(value);

/**
 * Complete with an error, returning false if already completed.
 *
 * @category updates
 */
export const fail = <A, E>(v: Deferred<A, E>, error: NoInfer<E>) =>
  v.fail(error);

/**
 * Return the completed result, or undefined if still pending.
 *
 * @category inspection
 */
export const poll = <A, E>(v: Deferred<A, E>): Result<A, E> | undefined => v.poll();

/**
 * Check whether completion has occurred.
 *
 * @category inspection
 */
export const isDone = <A, E>(v: Deferred<A, E>) => v.isDone();
const awaitResult = <A, E>(v: Deferred<A, E>): AsyncResult<A, E> => v.await();

/**
 * Wait for the shared result, or receive it immediately if already completed.
 *
 * @category waiting
 */
export { awaitResult as await };
