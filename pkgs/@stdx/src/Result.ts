/**
 * Represent success and expected failure as values, combine results and recover from errors.
 * Use `AsyncResult` for asynchronous work. In a `Result.gen` generator, `yield*` unwraps
 * a success or stops at the first failure.
 *
 * @example
 * ```ts
 * import { Result } from "@d4ario0/stdx";
 *
 * const number = Result.try(() => BigInt("42"));
 * if (number.ok) console.log(number.value); // 42n
 * ```
 * @module
 */
export { assertUnreachable } from "./_internal/shims/result-typescript/helpers.ts";

import {
  type AsyncResult,
  type IfGeneratorAsync,
  type InferGeneratorError,
  type InferGeneratorReturn,
  type Result as ResultBase,
  ResultFactory,
} from "./_internal/shims/result-typescript/result.ts";

export { NonExhaustiveError } from "./_internal/shims/result-typescript/matcher.ts";
export { AsyncResult } from "./_internal/shims/result-typescript/result.ts";

/**
 * Types for narrowing outcomes and extracting values and errors from operations.
 *
 * @category types
 */
export namespace Result {
  /** A failed result whose `error` is an `E`. Construct it with `Result.error(error)`. */
  export type Error<E> = ResultBase<never, E, false>;
  /** A successful result whose `value` is a `V`. Construct it with `Result.ok(value)`. */
  export type Ok<V> = ResultBase<V, never, true>;
  /**
   * Extract the failure type from a result or async result. Other types produce `never`.
   *
   * @example
   * ```ts
   * import type { Result } from "@d4ario0/stdx";
   *
   * type Lookup = Result<number, "missing" | "denied">;
   * type Failure = Result.InferError<Lookup>; // "missing" | "denied"
   * ```
   */
  export type InferError<T> =
    T extends AsyncResult<any, infer Error>
      ? Error
      : T extends Result<any, infer Error>
        ? Error
        : never;
  /**
   * Extract the success type from a result or async result. Other types pass through unchanged.
   *
   * @example
   * ```ts
   * import type { AsyncResult, Result } from "@d4ario0/stdx";
   *
   * type Count = Result.InferValue<AsyncResult<number, Error>>; // number
   * ```
   */
  export type InferValue<T> =
    T extends AsyncResult<infer Value, any>
      ? Value
      : T extends Result<infer Value, any>
        ? Value
        : T;
  /**
   * Infer the return type of `Result.gen` from a generator instance.
   * The error type includes failures from delegated results and the returned result.
   *
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * function* count() {
   *   const items = yield* Result.ok(["apple", "pear"]);
   *   return items.length;
   * }
   * type Count = Result.InferResultFromGenerator<ReturnType<typeof count>>;
   * ```
   */
  export type InferResultFromGenerator<T> = T extends Generator | AsyncGenerator
    ? IfGeneratorAsync<
        T,
        AsyncResult<InferGeneratorReturn<T>, InferGeneratorError<T>>,
        Result<InferGeneratorReturn<T>, InferGeneratorError<T>>
      >
    : never;
}

type Ok<Value> = [Value] extends [never] ? never : Result.Ok<Value>;
type Error<Err> = [Err] extends [never] ? never : Result.Error<Err>;

/**
 * An operation that either succeeds with a value or fails with an expected error.
 * Check `ok` to narrow the union before accessing `value` or `error`.
 *
 * @typeParam Value - The success value. Use `void` for a successful operation without a value.
 * @typeParam Err - The possible failures. Use a union for multiple failure cases.
 *
 * @example
 * ```ts
 * import { Result } from "@d4ario0/stdx";
 *
 * function divide(a: number, b: number): Result<number, "zero"> {
 *   return b === 0 ? Result.error("zero") : Result.ok(a / b);
 * }
 *
 * const result = divide(6, 2);
 * if (result.ok) console.log(result.value); // 3
 * else console.error(result.error);
 * ```
 *
 * @category types
 */
export type Result<Value, Err> = Ok<Value> | Error<Err>;

/**
 * Create and compose results. Use `Result.ok` and `Result.error` for known
 * outcomes, `Result.try` for code that can throw, and `Result.gen` for a
 * sequence of dependent operations.
 *
 * @example
 * ```ts
 * import { Result } from "@d4ario0/stdx";
 *
 * const total = Result.gen(function* () {
 *   const price = yield* Result.ok(12);
 *   const quantity = yield* Result.ok(3);
 *   return price * quantity;
 * });
 * console.log(total.getOrThrow()); // 36
 * ```
 *
 * @category construction
 */
export const Result: typeof ResultFactory = ResultFactory;

/**
 * Create a successful result. The same function as `Result.ok`.
 *
 * @example
 * ```ts
 * import { err, ok } from "@d4ario0/stdx/result";
 *
 * const half = (n: number) => (n % 2 === 0 ? ok(n / 2) : err("odd"));
 * console.log(half(4).ok); // true
 * ```
 *
 * @category construction
 */
export const ok: typeof ResultFactory.ok = ResultFactory.ok;

/**
 * Create a failed result. The same function as `Result.error`.
 *
 * @category construction
 */
export const err: typeof ResultFactory.error = ResultFactory.error;

/**
 * Define a fallible operation from a generator. The same function as `Result.fn`.
 *
 * @category construction
 */
export const fn: typeof ResultFactory.fn = ResultFactory.fn;

/**
 * Run a generator that unwraps results with `yield*`. The same function as `Result.gen`.
 *
 * @category construction
 */
export const gen: typeof ResultFactory.gen = ResultFactory.gen;
