/**
 * Coordinate asynchronous work with a value that can be completed once. Multiple
 * callers can await the same success or error. Use `poll` to inspect the outcome
 * without waiting, or `isDone` to check whether it has completed.
 *
 * @example
 * ```ts
 * import { Deferred } from "@d4ario0/stdx";
 *
 * const ready = Deferred.make<string>();
 * Deferred.succeed(ready, "ready");
 * const result = await Deferred.await(ready); // Ok("ready")
 * ```
 * @module
 */
import { AsyncResult, Result } from "../Result.ts";

const brand = /* @__PURE__ */ Symbol("Deferred");

/**
 * A one-shot result that can be completed exactly once.
 *
 * @category types
 */
export interface Deferred<A, E = never> {
  readonly [brand]: (value: A, error: E) => [A, E];
}

class State<A, E> implements Deferred<A, E> {
  declare readonly [brand]: (value: A, error: E) => [A, E];
  result?: Result<A, E>;
  resolve!: (result: Result<A, E>) => void;
  readonly completion = new AsyncResult<A, E>(resolve => {
    this.resolve = resolve;
  });
}

const state = <A, E>(v: Deferred<A, E>) => v as State<A, E>;

/**
 * Create an incomplete deferred value.
 *
 * @category construction
 */
export const make = <A, E = never>(): Deferred<A, E> => new State<A, E>();

/**
 * Test whether a value is a deferred.
 *
 * @category inspection
 */
export function isDeferred<A, E>(v: Deferred<A, E>): v is Deferred<A, E>;
export function isDeferred(v: unknown): v is Deferred<unknown, unknown>;
export function isDeferred(v: unknown): boolean {
  return v instanceof State;
}

/**
 * Complete with a result, returning false if already completed.
 *
 * @category updates
 */
export function complete<A, E>(v: Deferred<A, E>, result: NoInfer<Result<A, E>>): boolean {
  const s = state(v);
  if (s.result !== undefined) return false;
  s.result = result;
  s.resolve(result);
  return true;
}

/**
 * Complete successfully, returning false if already completed.
 *
 * @category updates
 */
export const succeed = <A, E>(v: Deferred<A, E>, value: NoInfer<A>) =>
  complete(v, Result.ok(value) as Result<A, E>);

/**
 * Complete with an error, returning false if already completed.
 *
 * @category updates
 */
export const fail = <A, E>(v: Deferred<A, E>, error: NoInfer<E>) =>
  complete(v, Result.error(error) as Result<A, E>);

/**
 * Return the completed result, or undefined if still pending.
 *
 * @category inspection
 */
export const poll = <A, E>(v: Deferred<A, E>): Result<A, E> | undefined => state(v).result;

/**
 * Check whether completion has occurred.
 *
 * @category inspection
 */
export const isDone = <A, E>(v: Deferred<A, E>) => state(v).result !== undefined;
const awaitResult = <A, E>(v: Deferred<A, E>): AsyncResult<A, E> => state(v).completion;

/**
 * Wait for the shared result, or receive it immediately if already completed.
 *
 * @category waiting
 */
export { awaitResult as await };
