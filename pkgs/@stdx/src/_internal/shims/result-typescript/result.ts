import type {
  AnyAsyncFunction,
  AnyFunction,
  AnyPromise,
  AnyValue,
  Contains,
  NativeError,
} from "./helpers.ts";
import { isAsyncFn, isAsyncGenerator, isFunction, isGenerator, isPromise } from "./helpers.ts";
import type { Result as OuterResult } from "../../../Result.ts";
import { Matcher } from "./matcher.ts";

type InferError<T> =
  T extends AsyncResult<any, infer Error>
    ? Error
    : T extends Result<any, infer Error>
      ? Error
      : never;
type InferValue<T> =
  T extends AsyncResult<infer Value, any> ? Value : T extends Result<infer Value, any> ? Value : T;

// A skipped callback cannot tell us whether an ordinary function would return a promise.
type SkippedError<T> = OuterResult<never, InferError<T>>;
type SkippedSuccess<T> = OuterResult<InferValue<T>, never>;

// What `tap` adds to the error channel: the failure of a returned (or awaited) result, if any.
type TapError<R> = 0 extends 1 & R ? never : R extends PromiseLike<infer P> ? TapError<P> : InferError<R>;
// A promise-returning `tap` makes the chain async; a skipped async `tap` keeps the sync failure.
// An action typed `any` (an untyped callback, a mock) is treated as returning nothing.
type TapResult<This, R> = 0 extends 1 & R
  ? OuterResult<InferValue<This>, InferError<This>>
  : R extends PromiseLike<any>
  ? SkippedError<This> | AsyncResult<InferValue<This>, InferError<This> | TapError<R>>
  : OuterResult<InferValue<This>, InferError<This> | TapError<R>>;

// The same for `tapError`: a skipped async `tapError` keeps the sync success.
type TapErrorResult<This, R> = 0 extends 1 & R
  ? OuterResult<InferValue<This>, InferError<This>>
  : R extends PromiseLike<any>
  ? SkippedSuccess<This> | AsyncResult<InferValue<This>, InferError<This> | TapError<R>>
  : OuterResult<InferValue<This>, InferError<This> | TapError<R>>;

// The failed result a `tap` or `tapError` action returned, or undefined for anything else.
function tapFailure(outcome: unknown): AnyOuterResult | undefined {
  return ResultFactory.isResult(outcome) && !outcome.ok ? outcome : undefined;
}

function caught(cause: unknown, transform?: (cause: unknown) => unknown) {
  if (transform) return transform(cause);
  return cause instanceof Error ? cause : new Error("Non-Error exception", { cause });
}

type AnyResult = Result<any, any>;
type AnyOuterResult = OuterResult<any, any>;
type AnyAsyncResult = AsyncResult<any, any>;

type ReturningValue<T> = Result<T, any> | AsyncResult<T, any> | Promise<ReturningValue<T>> | T;

type ReturningError<T> = Result<any, T> | AsyncResult<any, T> | Promise<ReturningError<T>>;

type ExtractValue<T> = T extends ReturningValue<infer Value> ? Value : T;
type ExtractError<T> = T extends ReturningError<infer Error> ? Error : never;

type ExtractValues<T extends any[]> = {
  [I in keyof T]: T[I] extends Generator | AsyncGenerator
    ? InferGeneratorReturn<T[I]>
    : ExtractValue<T[I]>;
};
type ExtractErrors<T extends any[]> = {
  [I in keyof T]: T[I] extends Generator | AsyncGenerator
    ? InferGeneratorError<T[I]>
    : ExtractError<T[I]>;
};

type ReturnsAsync<T> = Contains<T, AnyAsyncResult | AnyPromise | AsyncGenerator>;
type IfReturnsAsync<T, Yes, No> = ReturnsAsync<T> extends true ? Yes : No;

type ValueOr<Value, Err, Or> = [Err] extends [never]
  ? [Value] extends [never]
    ? Or
    : Value
  : Value | Or;

type ErrorOr<Value, Err, Or> = [Value] extends [never]
  ? [Err] extends [never]
    ? Or
    : Err
  : Err | Or;

type SyncOrAsyncGenerator<Y, R, N> = Generator<Y, R, N> | AsyncGenerator<Y, R, N>;

export type InferGeneratorReturn<T> =
  T extends SyncOrAsyncGenerator<any, infer R, any> ? ExtractValue<R> : never;

export type InferGeneratorError<T> = [T] extends [SyncOrAsyncGenerator<never, infer R, any>]
  ? InferError<R>
  : T extends SyncOrAsyncGenerator<{ error: infer E }, infer R, any>
    ? E | InferError<R>
    : never;

type IsGeneratorAsync<T> =
  T extends SyncOrAsyncGenerator<infer Info, infer R, any>
    ? Contains<Info, { async: true }> extends true
      ? true
      : Contains<T, AsyncGenerator<any, any, any>> extends true
        ? true
        : Contains<R, AnyAsyncResult> extends true
          ? true
          : false
    : false;

export type IfGeneratorAsync<T, Yes, No> = IsGeneratorAsync<T> extends true ? Yes : No;

type UnwrapList<T extends any[]> = {
  [I in keyof T]: T[I] extends AnyFunction<infer U> ? U : T[I];
};

type IsAsync<T> =
  IsGeneratorAsync<T> extends true
    ? true
    : T extends AnyPromise
      ? true
      : T extends AnyFunction<infer U>
        ? IsAsync<U>
        : never;

type ListContainsAsync<T extends any[]> = {
  [I in keyof T]: IsAsync<T[I]>;
}[number] extends false
  ? false
  : true;

type AccountForThrowing<T extends any[]> = {
  [I in keyof T]: T[I] extends AnyFunction | AnyPromise ? true : false;
}[number] extends false
  ? never
  : NativeError;

type FnResult<Args extends unknown[], T extends Generator | AsyncGenerator> = (...args: Args) => IfGeneratorAsync<
  T,
  AsyncResult<InferGeneratorReturn<T>, InferGeneratorError<T>>,
  OuterResult<InferGeneratorReturn<T>, InferGeneratorError<T>>
>;

/**
 * A promise that resolves to a {@link Result}. Chain transformations before
 * awaiting it, then check `ok` on the resolved result.
 *
 * @typeParam Value - The value available on success.
 * @typeParam Err - The expected failures carried by the result.
 *
 * @remarks
 * `Result.fromAsync` preserves promise rejections. Use `Result.fromAsyncCatching`
 * to turn a rejection into a failed result.
 *
 * @example
 * ```ts
 * import { Result } from "@d4ario0/stdx";
 *
 * const count = Result.fromAsync(Promise.resolve(["a", "b"])).map(items => items.length);
 * const result = await count;
 * if (result.ok) console.log(result.value); // 2
 * ```
 *
 * @category types
 */
export class AsyncResult<Value, Err> extends Promise<OuterResult<Value, Err>> {
  /**
   * @internal
   */
  constructor(executor: ConstructorParameters<typeof Promise>[0]) {
    super(executor as any);
  }

  /**
   * Utility getter to infer the value type of the result.
   * Note: this getter does not hold any value, it's only used for type inference.
   */
  declare $inferValue: Value;

  /**
   * Utility getter to infer the error type of the result.
   * Note: this getter does not hold any value, it's only used for type inference.
   */
  declare $inferError: Err;

  /** Delegate with `yield*` in `Result.gen` to await the result and stop on failure. */
  *[Symbol.iterator](): Generator<{ error: Err; async: true }, Value, any> {
    return yield this as any;
  }

  /**
   * Identify this instance as an AsyncResult.
   *
   * @category inspection
   */
  get isAsyncResult(): true {
    return true;
  }

  /**
   * Return the failure or `null` on success.
   *
   * @category inspection
   */
  async errorOrNull(): Promise<ErrorOr<Value, Err, null>> {
    const result = (await this) as Result<Value, Err>;
    return result.errorOrNull();
  }

  /**
   * Return the success value or `null` on failure.
   *
   * @category inspection
   */
  async getOrNull(): Promise<ValueOr<Value, Err, null>> {
    const result = (await this) as Result<Value, Err>;
    return result.getOrNull();
  }

  /**
   * Retrieves the encapsulated value of the result, or a default value if the result is a failure.
   *
   * @param defaultValue - The value to return if the result is a failure.
   *
   * @returns The encapsulated value if the result is successful, otherwise the default value.
   *
   * @example
   * obtaining the value of a result, or a default value
   * ```ts
   * declare const result: AsyncResult<number, Error>;
   *
   * const value = await result.getOrDefault(0); // number
   * ```
   *
   * @example
   * using a different type for the default value
   * ```ts
   * declare const result: AsyncResult<number, Error>;
   *
   * const value = await result.getOrDefault("default"); // number | string
   * ```
   *
   * @category inspection
   */
  async getOrDefault<Else>(defaultValue: Value | Else): Promise<Value | Else> {
    const result = (await this) as Result<Value, Err>;
    return result.getOrDefault(defaultValue);
  }

  /**
   * Retrieves the value of the result, or transforms the error using the `onFailure` callback into a value.
   *
   * @param onFailure - callback function which allows you to transform the error into a value. The callback can be async as well.
   * @returns either the value if the result is successful, or the transformed error.
   *
   * @example
   * transforming the error into a value
   * ```ts
   * declare const result: AsyncResult<number, Error>;
   *
   * const value = await result.getOrElse((error) => 0); // number
   * ```
   *
   * @example
   * using an async callback
   * ```ts
   * const value = await result.getOrElse(async (error) => 0); // number
   * ```
   *
   * @category inspection
   */
  async getOrElse<This extends AnyAsyncResult, Else>(
    this: This,
    onFailure: (error: InferError<This>) => Else,
  ) {
    const result = (await this) as Result<Value, InferError<This>>;
    return result.getOrElse<typeof result, Else>(onFailure) as Promise<
      InferValue<This> | (Else extends AnyPromise ? Awaited<Else> : Else)
    >;
  }

  /**
   * Resolve to the success value or reject with the stored error itself on failure.
   *
   * @category inspection
   */
  async getOrThrow(): Promise<Value> {
    const result = (await this) as Result<Value, Err>;
    return result.getOrThrow();
  }

  /**
   * Returns the result of the `onSuccess` callback when the result represents success or
   * the result of the `onFailure` callback when the result represents a failure.
   *
   * > [!NOTE]
   * > Any exceptions that might be thrown inside the callbacks are not caught, so it is your responsibility
   * > to handle these exceptions
   *
   * @param onSuccess - callback function to run when the result is successful. The callback can be async as well.
   * @param onFailure - callback function to run when the result is a failure. The callback can be async as well.
   * @returns the result of the callback that was executed.
   *
   * @example
   * folding a result to a response-like object
   *
   * ```ts
   * declare const result: AsyncResult<User, NotFoundError | UserDeactivatedError>;
   *
   * const response = await result.fold(
   *   (user) => ({ status: 200, body: user }),
   *   (error) => {
   *     switch (error.type) {
   *       case "not-found":
   *         return { status: 404, body: "User not found" };
   *       case "user-deactivated":
   *         return { status: 403, body: "User is deactivated" };
   *     }
   *   }
   * );
   * ```
   *
   * @category matching
   */
  async fold<This extends AnyAsyncResult, SuccessResult, FailureResult>(
    this: This,
    onSuccess: (value: InferValue<This>) => SuccessResult,
    onFailure: (error: InferError<This>) => FailureResult,
  ) {
    const result = (await this) as Result<InferValue<This>, InferError<This>>;
    return result.fold(onSuccess, onFailure) as Promise<
      | (SuccessResult extends AnyPromise ? Awaited<SuccessResult> : SuccessResult)
      | (FailureResult extends AnyPromise ? Awaited<FailureResult> : FailureResult)
    >;
  }

  /**
   * Run a side effect with the error and keep the failure: error logs, alerts, metrics. Successes
   * skip `action` and pass through unchanged.
   *
   * When `action` returns a `Result` or `AsyncResult` (or a promise of one), a failure there
   * replaces the original one, as with Effect's `tapError`; a success there is discarded and the
   * original failure kept. Any other return value is ignored. An exception thrown by `action`
   * rejects the chain.
   *
   * @example
   * ```ts
   * declare const amount: AsyncResult<number, Error>;
   *
   * amount.tapError(error => console.error("charge failed", error)); // AsyncResult<number, Error>
   * ```
   *
   * @category observation
   */
  tapError<This extends AnyAsyncResult, R>(
    this: This,
    action: (error: InferError<This>) => R,
  ): AsyncResult<InferValue<This>, InferError<This> | TapError<R>> {
    return new AsyncResult((resolve, reject) =>
      this.then(async (result) => {
        if (result.ok) return resolve(result);
        const outcome: unknown = await action(result.error as InferError<This>);
        resolve(tapFailure(outcome) ?? result);
      }).catch(reject),
    );
  }

  /**
   * Run a side effect with the success value and keep the value: server logs, metrics, audit
   * records. Failures skip `action` and pass through unchanged.
   *
   * When `action` returns a `Result` or `AsyncResult` (or a promise of one), a failure there
   * becomes the failure of the chain, as with Effect's `tap`; its success value is discarded.
   * Any other return value is ignored. An exception thrown by `action` rejects the chain.
   *
   * @example
   * ```ts
   * declare const amount: AsyncResult<number, Error>;
   * declare function audit(amount: number): AsyncResult<void, AuditError>;
   *
   * amount
   *   .tap(value => console.log(`amount: ${value}`)) // AsyncResult<number, Error>
   *   .tap(value => audit(value)); // AsyncResult<number, Error | AuditError>
   * ```
   *
   * @category observation
   */
  tap<This extends AnyAsyncResult, R>(
    this: This,
    action: (value: InferValue<This>) => R,
  ): AsyncResult<InferValue<This>, InferError<This> | TapError<R>> {
    return new AsyncResult((resolve, reject) =>
      this.then(async (result) => {
        if (!result.ok) return resolve(result);
        const outcome: unknown = await action(result.value as InferValue<This>);
        resolve(tapFailure(outcome) ?? result);
      }).catch(reject),
    );
  }

  /**
   * Fail with `onFail(value)` when `predicate` returns false for the success value.
   * A type guard narrows the success type. Existing failures pass through unchanged.
   *
   * @category transformation
   */
  filterOrFail<This extends AnyAsyncResult, Narrowed extends InferValue<This>, NewError>(
    this: This,
    predicate: (value: InferValue<This>) => value is Narrowed,
    onFail: (value: InferValue<This>) => NewError,
  ): AsyncResult<Narrowed, InferError<This> | NewError>;
  filterOrFail<This extends AnyAsyncResult, NewError>(
    this: This,
    predicate: (value: InferValue<This>) => boolean,
    onFail: (value: InferValue<This>) => NewError,
  ): AsyncResult<InferValue<This>, InferError<This> | NewError>;
  filterOrFail(predicate: (value: any) => boolean, onFail: (value: any) => unknown) {
    return new AsyncResult((resolve, reject) => {
      this.then(result =>
        result.ok && !predicate(result.value) ? ResultFactory.error(onFail(result.value)) : result,
      ).then(resolve, reject);
    });
  }

  /**
   * Chain a Result or promised Result on success, preserving failures from either step.
   *
   * @category transformation
   */
  flatMap<This extends AnyAsyncResult, Next extends AnyOuterResult | Promise<AnyOuterResult>>(
    this: This,
    transform: (value: InferValue<This>) => Next,
  ): AsyncResult<InferValue<Awaited<Next>>, InferError<This> | InferError<Awaited<Next>>> {
    return new AsyncResult((resolve, reject) => {
      this.then(result => result.ok ? transform(result.value) : result).then(resolve, reject);
    });
  }

  /**
   * Transforms the value of a successful result using the `transform` callback.
   * The `transform` callback can also be a generator function or a function that
   * returns other {@link Result} or {@link AsyncResult} instances, which will be returned
   * as-is (the `Error` types will be merged). Conceptually, it is similar to `Array.flatMap`.
   * This map operation will be ignored if the current result represents a failure.
   *
   * @param transform - callback function to transform the value of the result. The callback can be async or a generator function as well.
   * @returns a new {@linkcode AsyncResult} instance with the transformed value
   *
   * > [!NOTE]
   * > Any exceptions that might be thrown inside the `transform` callback are not caught, so it is your responsibility
   * > to handle these exceptions. Please refer to {@linkcode AsyncResult.mapCatching} for a version that catches exceptions
   * > and encapsulates them in a failed result.
   *
   * @example
   * transforming the value of a result
   * ```ts
   * declare const result: AsyncResult<number, Error>;
   *
   * const transformed = result.map((value) => value * 2); // AsyncResult<number, Error>
   * ```
   *
   * @example
   * returning a result instance
   * ```ts
   * declare const result: AsyncResult<number, Error>;
   * declare function multiplyByTwo(value: number): Result<number, Error>;
   *
   * const transformed = result.map((value) => multiplyByTwo(value)); // AsyncResult<number, Error>
   * ```
   *
   * @example
   * doing an async transformation
   * ```ts
   * declare const result: AsyncResult<number, Error>;
   *
   * const transformed = result.map(async (value) => value * 2); // AsyncResult<number, Error>
   * ```
   *
   * @example
   * returning an async result instance
   *
   * ```ts
   * declare const result: AsyncResult<number, Error>;
   * declare function storeValue(value: number): AsyncResult<boolean, Error>;
   *
   * const transformed = result.map((value) => storeValue(value)); // AsyncResult<boolean, Error>
   * ```
   *
   * @example
   * using a generator function to transform the value
   * ```ts
   * function* doubleValue(value: number) {
   *   return value * 2;
   * }
   *
   * declare const result: AsyncResult<number, Error>;
   * const transformed = result.map(doubleValue); // AsyncResult<number, Error>
   * ```
   *
   * @category transformation
   */
  map<This extends AnyAsyncResult, ReturnType, U = Awaited<ReturnType>>(
    this: This,
    transform: (value: InferValue<This>) => ReturnType,
  ) {
    return new AsyncResult<any, any>((resolve, reject) => {
      this.then(async (result) => resolve(await result.map(transform))).catch(reject);
    }) as [InferValue<This>] extends [never]
      ? AsyncResult<InferValue<This>, InferError<This>>
      : [ReturnType] extends [Generator | AsyncGenerator]
        ? AsyncResult<
            InferGeneratorReturn<ReturnType>,
            InferGeneratorError<ReturnType> | InferError<This>
          >
        : [ReturnType] extends [Promise<infer PValue>]
          ? PValue extends U
            ? AsyncResult<ExtractValue<U>, InferError<This> | ExtractError<U>>
            : never
          : ReturnType extends U
            ? AsyncResult<ExtractValue<U>, InferError<This> | ExtractError<U>>
            : never;
  }

  /**
   * Like {@linkcode AsyncResult.map} it transforms the value of a successful result using the `transformValue` callback.
   * In addition, it catches any exceptions that might be thrown inside the `transformValue` callback and encapsulates them
   * in a failed result.
   *
   * @param transformValue - callback function to transform the value of the result. The callback can be async or a generator function as well.
   * @param transformError - callback function to transform any potential caught error while transforming the value.
   * @returns a new {@linkcode AsyncResult} instance with the transformed value
   *
   * @category transformation
   */
  mapCatching<
    This extends AnyAsyncResult,
    ReturnType,
    ErrorType = NativeError,
    U = Awaited<ReturnType>,
  >(
    this: This,
    transformValue: (value: InferValue<This>) => ReturnType,
    transformError?: (error: unknown) => ErrorType,
  ) {
    return new AsyncResult<any, any>((resolve, reject) => {
      this.map(transformValue)
        .then((result) => resolve(result as AnyOuterResult))
        .catch((error: unknown) => {
          try {
            resolve(ResultFactory.error(caught(error, transformError)));
          } catch (err) {
            reject(err);
          }
        });
    }) as [InferValue<This>] extends [never]
      ? AsyncResult<InferValue<This>, InferError<This>>
      : [ReturnType] extends [Generator | AsyncGenerator]
        ? AsyncResult<
            InferGeneratorReturn<ReturnType>,
            InferGeneratorError<ReturnType> | InferError<This> | ErrorType
          >
        : [ReturnType] extends [Promise<infer PValue>]
          ? PValue extends U
            ? AsyncResult<ExtractValue<U>, InferError<This> | ExtractError<U> | ErrorType>
            : never
          : ReturnType extends U
            ? AsyncResult<ExtractValue<U>, InferError<This> | ExtractError<U> | ErrorType>
            : never;
  }

  /**
   * Transforms the encapsulated error of a failed result using the `transform` callback into a new error.
   * This can be useful for instance to capture similar or related errors and treat them as a single higher-level error type
   * @param transform - callback function to transform the error of the result.
   * @returns new {@linkcode AsyncResult} instance with the transformed error.
   *
   * @example
   * transforming the error of a result
   * ```ts
   * const result = Result.try(() => fetch("https://example.com"))
   *  .mapCatching((response) => response.json() as Promise<Data>)
   *  .mapError((error) => new FetchDataError("Failed to fetch data", { cause: error }));
   * // AsyncResult<Data, FetchDataError>;
   * ```
   *
   * @category transformation
   */
  mapError<This extends AnyAsyncResult, NewError>(
    this: This,
    transform: (error: InferError<This>) => NewError,
  ) {
    return new AsyncResult<InferValue<This>, NewError>((resolve, reject) =>
      this.then(async (result) => {
        try {
          resolve(result.mapError(transform) as OuterResult<InferValue<This>, NewError>);
        } catch (error) {
          reject(error);
        }
      }).catch(reject),
    );
  }

  /**
   * Transforms a failed result using the `onFailure` callback into a successful result. Useful for falling back to
   * other scenarios when a previous operation fails.
   * The `onFailure` callback can also be a generator function or a function that
   * returns other {@link Result} or {@link AsyncResult} instances, which will be returned as-is (much like Array.flatMap).
   * After a recovery, logically, the result can only be a success. Therefore, the error type is set to `never`, unless
   * the `onFailure` callback returns a result-instance with another error type.
   *
   * @param onFailure - callback function to transform the error of the result. The callback can be async or a generator function as well.
   * @returns a new successful {@linkcode AsyncResult} instance when the result represents a failure, or the original instance
   * if it represents a success.
   *
   * > [!NOTE]
   * > Any exceptions that might be thrown inside the `onFailure` callback are not caught, so it is your responsibility
   * > to handle these exceptions. Please refer to {@linkcode AsyncResult.recoverCatching} for a version that catches exceptions
   * > and encapsulates them in a failed result.
   *
   * @example
   * transforming the error into a value
   * Note: Since we recover after trying to persist in the database, we can assume that the `DbError` has been taken care
   * of and therefore it has been removed from the final result.
   * ```ts
   * declare function persistInDB(item: Item): AsyncResult<Item, DbError>;
   * declare function persistLocally(item: Item): AsyncResult<Item, IOError>;
   *
   * persistInDB(item).recover(() => persistLocally(item)); // AsyncResult<Item, IOError>
   * ```
   *
   * @category recovery
   */
  recover<This extends AnyAsyncResult, ReturnType, U = Awaited<ReturnType>>(
    this: This,
    onFailure: (error: InferError<This>) => ReturnType,
  ) {
    return new AsyncResult((resolve, reject) =>
      this.then(async (result) => {
        try {
          const outcome = await result.recover(onFailure);
          resolve(outcome as any);
        } catch (error) {
          reject(error);
        }
      }).catch(reject),
    ) as [InferError<This>] extends [never]
      ? AsyncResult<InferValue<This>, InferError<This>>
      : [ReturnType] extends [Generator | AsyncGenerator]
        ? AsyncResult<
            InferGeneratorReturn<ReturnType> | InferValue<This>,
            InferGeneratorError<ReturnType>
          >
        : [ReturnType] extends [Promise<infer PValue>]
          ? PValue extends U
            ? AsyncResult<InferValue<This> | ExtractValue<U>, ExtractError<U>>
            : never
          : ReturnType extends U
            ? AsyncResult<InferValue<This> | ExtractValue<U>, ExtractError<U>>
            : never;
  }

  /**
   * Like {@linkcode AsyncResult.recover} it transforms a failed result using the `onFailure` callback into a successful result.
   * In addition, it catches any exceptions that might be thrown inside the `onFailure` callback and encapsulates them
   * in a failed result.
   *
   * @param onFailure - callback function to transform the error of the result. The callback can be async or a generator function as well.
   * @param transformError - callback function to transform any potential caught error while recovering the result.
   * @returns a new successful {@linkcode AsyncResult} instance when the result represents a failure, or the original instance
   * if it represents a success.
   *
   * @category recovery
   */
  recoverCatching<
    This extends AnyAsyncResult,
    ReturnType,
    ErrorType = NativeError,
    U = Awaited<ReturnType>,
  >(
    this: This,
    onFailure: (error: InferError<This>) => ReturnType,
    transformError?: (error: unknown) => ErrorType,
  ) {
    return new AsyncResult<any, any>((resolve, reject) =>
      this.then((result) => {
        resolve(result.recoverCatching(onFailure, transformError) as any);
      }).catch(reject),
    ) as [InferError<This>] extends [never]
      ? AsyncResult<InferValue<This>, InferError<This>>
      : [ReturnType] extends [Generator | AsyncGenerator]
        ? AsyncResult<
            InferGeneratorReturn<ReturnType> | InferValue<This>,
            InferGeneratorError<ReturnType> | ErrorType
          >
        : [ReturnType] extends [Promise<infer PValue>]
          ? PValue extends U
            ? AsyncResult<InferValue<This> | ExtractValue<U>, ExtractError<U> | ErrorType>
            : never
          : ReturnType extends U
            ? AsyncResult<InferValue<This> | ExtractValue<U>, ExtractError<U> | ErrorType>
            : never;
  }

  /**
   * Print-friendly representation of the `AsyncResult` instance.
   *
   * @category conversion
   */
  override toString(): string {
    return "AsyncResult";
  }

  /**
   * @internal
   */
  static error<Error>(error: Error): AsyncResult<never, Error> {
    return new AsyncResult((resolve) =>
      resolve(ResultFactory.error(error) as OuterResult<never, Error>),
    );
  }

  /**
   * @internal
   */
  static ok<Value>(value: Value): AsyncResult<Value, never> {
    return new AsyncResult((resolve) =>
      resolve(ResultFactory.ok(value) as OuterResult<Value, never>),
    );
  }

  /**
   * @internal
   */
  static fromPromise(promise: AnyPromise) {
    return new AsyncResult((resolve, reject) => {
      promise
        .then((value) => resolve(ResultFactory.isResult(value) ? value : ResultFactory.ok(value)))
        .catch(reject);
    });
  }

  /**
   * @internal
   */
  static fromPromiseCatching(promise: AnyPromise, transform?: (error: unknown) => unknown) {
    return new AsyncResult((resolve, reject) => {
      promise
        .then((value) => resolve(ResultFactory.isResult(value) ? value : ResultFactory.ok(value)))
        .catch((caughtError) => {
          resolve(ResultFactory.error(caught(caughtError, transform)));
        })
        .catch(reject);
    });
  }
}

/**
 * Represents the outcome of an operation that can either succeed or fail.
 */
export class Result<Value, Err, Ok extends boolean = boolean> {
  private readonly _value: Value;
  private readonly _error: Err;

  constructor(value: Value, error: Err) {
    this._value = value;
    this._error = error;
  }

  /**
   * Utility getter to infer the value type of the result.
   * Note: this getter does not hold any value, it's only used for type inference.
   */
  declare $inferValue: Value;

  /**
   * Utility getter to infer the error type of the result.
   * Note: this getter does not hold any value, it's only used for type inference.
   */
  declare $inferError: Err;

  /** Delegate with `yield*` in `Result.gen` to unwrap success or stop on failure. */
  *[Symbol.iterator](): Generator<{ error: Err; async: false }, Value, any> {
    return yield this as any;
  }

  /**
   * Identify this instance as a Result.
   *
   * @category inspection
   */
  get isResult(): true {
    return true;
  }

  /**
   * Read the success value or `undefined` on failure. Check `ok` to narrow the result.
   *
   * @category inspection
   */
  get value() {
    return this._value as Ok extends true ? Value : undefined;
  }

  /**
   * Read the failure or `undefined` on success. Check `ok` to narrow the result.
   *
   * @category inspection
   */
  get error() {
    return this._error as Ok extends false ? Err : undefined;
  }

  private get success() {
    return this.error === undefined;
  }

  private get failure() {
    return this.error !== undefined;
  }

  /**
   * Check whether the operation succeeded and narrow the result to its matching variant.
   *
   * @category inspection
   */
  get ok() {
    return this.success as Ok;
  }

  /**
   * Return the failure or `null` on success.
   *
   * @category inspection
   */
  errorOrNull() {
    return (this.failure ? this._error : null) as ErrorOr<Value, Err, null>;
  }

  /**
   * Return the success value or `null` on failure.
   *
   * @category inspection
   */
  getOrNull() {
    return (this.success ? this._value : null) as ValueOr<Value, Err, null>;
  }

  /**
   * Retrieves the value of the result, or a default value if the result is a failure.
   *
   * @param defaultValue - The value to return if the result is a failure.
   *
   * @returns The encapsulated value if the result is successful, otherwise the default value.
   *
   * @example
   * obtaining the value of a result, or a default value
   * ```ts
   * declare const result: Result<number, Error>;
   *
   * const value = result.getOrDefault(0); // number
   * ```
   *
   * @example
   * using a different type for the default value
   * ```ts
   * declare const result: Result<number, Error>;
   *
   * const value = result.getOrDefault("default"); // number | string
   * ```
   *
   * @category inspection
   */
  getOrDefault<Else>(defaultValue: Else): Value | Else {
    return this.success ? this._value : defaultValue;
  }

  /**
   * Retrieves the value of the result, or transforms the error using the `onFailure` callback into a value.
   *
   * @param onFailure - callback function which allows you to transform the error into a value. The callback can be async as well.
   * @returns either the value if the result is successful, or the transformed error.
   *
   * @example
   * transforming the error into a value
   * ```ts
   * declare const result: Result<number, Error>;
   *
   * const value = result.getOrElse((error) => 0); // number
   * ```
   *
   * @example
   * using an async callback
   * ```ts
   * const value = await result.getOrElse(async (error) => 0); // Promise<number>
   * ```
   *
   * @category inspection
   */
  getOrElse<This extends AnyResult, Else>(
    this: This,
    onFailure: (error: InferError<This>) => Else,
  ): Else extends Promise<infer U> ? Promise<Value | U> : Value | Else {
    if (isAsyncFn(onFailure)) {
      return (this.success ? Promise.resolve(this._value) : onFailure(this._error)) as any;
    }

    return this.success ? this._value : (onFailure(this._error) as any);
  }

  /**
   * Return the success value.
   *
   * @throws The stored error itself on failure, even if it is not an `Error` instance.
   *
   * @category inspection
   */
  getOrThrow(): Value {
    if (this.success) {
      return this._value;
    }

    throw this._error;
  }

  /**
   * Returns the result of the `onSuccess` callback when the result represents success or
   * the result of the `onFailure` callback when the result represents a failure.
   *
   * > [!NOTE]
   * > Any exceptions that might be thrown inside the callbacks are not caught, so it is your responsibility
   * > to handle these exceptions
   *
   * @param onSuccess - callback function to run when the result is successful. The callback can be async as well.
   * @param onFailure - callback function to run when the result is a failure. The callback can be async as well.
   * @returns the result of the callback that was executed.
   *
   * @example
   * folding a result to a response-like object
   *
   * ```ts
   * declare const result: Result<User, NotFoundError | UserDeactivatedError>;
   *
   * const response = result.fold(
   *   (user) => ({ status: 200, body: user }),
   *   (error) => {
   *     switch (error.type) {
   *       case "not-found":
   *         return { status: 404, body: "User not found" };
   *       case "user-deactivated":
   *         return { status: 403, body: "User is deactivated" };
   *     }
   *   }
   * );
   * ```
   *
   * @category matching
   */
  fold<This extends AnyResult, SuccessResult, FailureResult>(
    this: This,
    onSuccess: (value: InferValue<This>) => SuccessResult,
    onFailure: (error: InferError<This>) => FailureResult,
  ) {
    const isAsync = isAsyncFn(onSuccess) || isAsyncFn(onFailure);

    const outcome = this.success
      ? onSuccess(this._value as InferValue<This>)
      : onFailure(this._error as InferError<This>);

    return (isAsync && !isPromise(outcome) ? Promise.resolve(outcome) : outcome) as Contains<
      SuccessResult | FailureResult,
      AnyPromise
    > extends true
      ? Promise<Awaited<SuccessResult> | Awaited<FailureResult>>
      : SuccessResult | FailureResult;
  }

  /**
   * Build a matcher for a failure after narrowing with `!result.ok`. Register handlers with
   * `when` and optionally a fallback with `else`. Calling `run()` without a matching case
   * or fallback throws `NonExhaustiveError`.
   *
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const result = Result.error("missing");
   * result.match().when("missing", () => 404).run(); // 404
   * ```
   *
   * @category matching
   */
  match<This extends AnyResult>(this: This) {
    return (this.failure ? new Matcher(this._error) : undefined) as [InferValue<This>] extends [
      never,
    ]
      ? Matcher<InferError<This>>
      : "'match()' can only be called on a failed result. Please narrow the result by checking the 'ok' property.";
  }

  /**
   * Run a side effect with the error and keep the failure: error logs, alerts, metrics. Successes
   * skip `action` and pass through unchanged.
   *
   * When `action` returns a `Result` or `AsyncResult` (or a promise of one), a failure there
   * replaces the original one, as with Effect's `tapError`; a success there is discarded and the
   * original failure kept. Any other return value is ignored. An `action` that returns a promise
   * makes the chain an {@link AsyncResult}. An exception thrown by `action` is not caught.
   *
   * @example
   * ```ts
   * declare const total: Result<number, Error>;
   *
   * total
   *   .tapError(error => console.error("charge failed", error)) // Result<number, Error>
   *   .map(value => value * 2);
   * ```
   *
   * @category observation
   */
  tapError<This extends AnyResult, R>(this: This, action: (error: InferError<This>) => R): TapErrorResult<This, R>;
  tapError(action: (error: Err) => unknown): unknown {
    if (this.success) return isAsyncFn(action) ? AsyncResult.ok(this._value) : this;
    const outcome = action(this._error);
    if (isPromise(outcome)) {
      return new AsyncResult((resolve, reject) => {
        (outcome as Promise<unknown>).then((settled) => resolve((tapFailure(settled) ?? this) as any), reject);
      });
    }
    return tapFailure(outcome) ?? this;
  }

  /**
   * Run a side effect with the success value and keep the value: server logs, metrics, audit
   * records. Failures skip `action` and pass through unchanged.
   *
   * When `action` returns a `Result` or `AsyncResult` (or a promise of one), a failure there
   * becomes the failure of the chain, as with Effect's `tap`; its success value is discarded.
   * Any other return value is ignored. An `action` that returns a promise makes the chain an
   * {@link AsyncResult}. An exception thrown by `action` is not caught.
   *
   * @example
   * ```ts
   * declare const total: Result<number, Error>;
   * declare function audit(amount: number): Result<void, AuditError>;
   *
   * total
   *   .tap(value => console.log(`amount: ${value}`)) // Result<number, Error>
   *   .tap(value => audit(value)) // Result<number, Error | AuditError>
   *   .map(value => value * 2);
   * ```
   *
   * @category observation
   */
  tap<This extends AnyResult, R>(this: This, action: (value: InferValue<This>) => R): TapResult<This, R>;
  tap(action: (value: Value) => unknown): unknown {
    if (!this.success) return isAsyncFn(action) ? AsyncResult.error(this._error) : this;
    const outcome = action(this._value);
    if (isPromise(outcome)) {
      return new AsyncResult((resolve, reject) => {
        (outcome as Promise<unknown>).then((settled) => resolve((tapFailure(settled) ?? this) as any), reject);
      });
    }
    return tapFailure(outcome) ?? this;
  }

  /**
   * Fail with `onFail(value)` when `predicate` returns false for the success value.
   * A type guard narrows the success type. Existing failures pass through unchanged.
   *
   * @category transformation
   */
  filterOrFail<This extends AnyResult, Narrowed extends InferValue<This>, NewError>(
    this: This,
    predicate: (value: InferValue<This>) => value is Narrowed,
    onFail: (value: InferValue<This>) => NewError,
  ): OuterResult<Narrowed, InferError<This> | NewError>;
  filterOrFail<This extends AnyResult, NewError>(
    this: This,
    predicate: (value: InferValue<This>) => boolean,
    onFail: (value: InferValue<This>) => NewError,
  ): OuterResult<InferValue<This>, InferError<This> | NewError>;
  filterOrFail(predicate: (value: any) => boolean, onFail: (value: any) => unknown): any {
    return this.success && !predicate(this._value) ? ResultFactory.error(onFail(this._value)) : this;
  }

  /**
   * Chain a synchronous Result on success, preserving failures from either step.
   *
   * @category transformation
   */
  flatMap<This extends AnyResult, Next extends AnyOuterResult>(
    this: This,
    transform: (value: InferValue<This>) => Next,
  ): OuterResult<InferValue<Next>, InferError<This> | InferError<Next>>;
  flatMap(transform: (value: Value) => AnyOuterResult) {
    return this.success ? transform(this._value) : this;
  }

  /**
   * Transforms the value of a successful result using the `transform` callback.
   * The `transform` callback can also be a generator function or a function that
   * returns other {@link Result} or {@link AsyncResult} instances, which will be returned
   * as-is (the `Error` types will be merged). Conceptually, it is similar to `Array.flatMap`.
   * This map operation will be ignored if the current result represents a failure.
   *
   * @param transform - callback function to transform the value of the result. The callback can be async or a generator function as well.
   * @returns a new {@linkcode Result} instance with the transformed value, or a new {@linkcode AsyncResult} instance
   * if the transform function is async.
   *
   * > [!NOTE]
   * > Any exceptions that might be thrown inside the `transform` callback are not caught, so it is your responsibility
   * > to handle these exceptions. Please refer to `Result.mapCatching` for a version that catches exceptions
   * > and encapsulates them in a failed result.
   *
   * @example
   * transforming the value of a result
   * ```ts
   * declare const result: Result<number, Error>;
   *
   * const transformed = result.map((value) => value * 2); // Result<number, Error>
   * ```
   *
   * @example
   * returning a result instance
   * ```ts
   * declare const result: Result<number, Error>;
   * declare function multiplyByTwo(value: number): Result<number, Error>;
   *
   * const transformed = result.map((value) => multiplyByTwo(value)); // Result<number, Error>
   * ```
   *
   * @example
   * doing an async transformation
   * ```ts
   * declare const result: Result<number, Error>;
   *
   * const transformed = result.mapAsync(async (value) => value * 2); // AsyncResult<number, Error>
   * ```
   *
   * @example
   * returning an async result instance
   *
   * ```ts
   * declare const result: Result<number, Error>;
   * declare function storeValue(value: number): AsyncResult<boolean, Error>;
   *
   * const transformed = result.mapAsync((value) => storeValue(value)); // AsyncResult<boolean, Error>
   * ```
   *
   * @example
   * using a generator function to transform the value
   * ```ts
   * function* doubleValue(value: number) {
   *   return value * 2;
   * }
   *
   * declare const result: Result<number, Error>;
   * const transformed = result.map(doubleValue); // Result<number, Error>
   * ```
   *
   * @category transformation
   */
  map<This extends AnyResult, ReturnType, U = Awaited<ReturnType>>(
    this: This,
    transform: (value: InferValue<This>) => ReturnType,
  ) {
    return (
      this.success
        ? ResultFactory.run(() => transform(this._value))
        : isAsyncFn(transform)
          ? AsyncResult.error(this._error)
          : this
    ) as
      // Only failure is possible when the success type is never.
      [InferValue<This>] extends [never]
        ? IfReturnsAsync<ReturnType, SkippedError<This> | AsyncResult<InferValue<This>, InferError<This>>, SkippedError<This>>
        : // In case of a generator function callback...
          [ReturnType] extends [Generator | AsyncGenerator]
          ? IfGeneratorAsync<
              ReturnType,
              SkippedError<This> | AsyncResult<
                InferGeneratorReturn<ReturnType>,
                InferGeneratorError<ReturnType> | InferError<This>
              >,
              OuterResult<
                InferGeneratorReturn<ReturnType>,
                InferGeneratorError<ReturnType> | InferError<This>
              >
            >
          : //  In case of an async function callback...
            [ReturnType] extends [Promise<infer PValue>]
            ? PValue extends U
              ? SkippedError<This> | AsyncResult<ExtractValue<U>, InferError<This> | ExtractError<U>>
              : never
            : // In case of a regular function callback...
              IfReturnsAsync<
                ReturnType,
                ReturnType extends U
                  ? SkippedError<This> | AsyncResult<ExtractValue<U>, InferError<This> | ExtractError<U>>
                  : never,
                ReturnType extends U
                  ? OuterResult<ExtractValue<U>, InferError<This> | ExtractError<U>>
                  : never
              >;
  }

  /**
   * Always return an AsyncResult, even when the transform is skipped.
   *
   * @category transformation
   */
  mapAsync<This extends AnyResult, T>(
    this: This,
    transform: (value: InferValue<This>) => Promise<T>,
  ): AsyncResult<InferValue<T>, InferError<This> | InferError<T>> {
    return new AsyncResult((resolve, reject) => {
      if (this.failure) return resolve(this);
      transform(this._value).then(value => {
        resolve(ResultFactory.isResult(value) ? value : ResultFactory.ok(value));
      }).catch(reject);
    });
  }

  /**
   * Like `Result.map` it transforms the value of a successful result using the `transformValue` callback.
   * In addition, it catches any exceptions that might be thrown inside the `transformValue` callback and encapsulates them
   * in a failed result.
   *
   * @param transformValue - callback function to transform the value of the result. The callback can be async or a generator function as well.
   * @param transformError - callback function to transform any potential caught error while transforming the value.
   * @returns a new {@linkcode Result} instance with the transformed value, or a new {@linkcode AsyncResult} instance
   * if the transform function is async.
   *
   * @category transformation
   */
  mapCatching<This extends AnyResult, ReturnType, ErrorType = NativeError, U = Awaited<ReturnType>>(
    this: This,
    transformValue: (value: InferValue<This>) => ReturnType,
    transformError?: (err: unknown) => ErrorType,
  ) {
    return (this.success
      ? ResultFactory.try(() => transformValue(this._value), transformError as AnyFunction)
      : this) as unknown as
      // Only failure is possible when the success type is never.
      [InferValue<This>] extends [never]
        ? OuterResult<InferValue<This>, InferError<This>>
        : // In case of a generator function callback...
          [ReturnType] extends [Generator | AsyncGenerator]
          ? IfGeneratorAsync<
              ReturnType,
              SkippedError<This> | AsyncResult<
                InferGeneratorReturn<ReturnType>,
                InferGeneratorError<ReturnType> | InferError<This> | ErrorType
              >,
              OuterResult<
                InferGeneratorReturn<ReturnType>,
                InferGeneratorError<ReturnType> | InferError<This> | ErrorType
              >
            >
          : // In case of an async function callback...
            [ReturnType] extends [Promise<infer PValue>]
            ? PValue extends U
              ? SkippedError<This> | AsyncResult<ExtractValue<U>, InferError<This> | ExtractError<U> | ErrorType>
              : never
            : // In case of a regular function callback...
              IfReturnsAsync<
                ReturnType,
                ReturnType extends U
                  ? SkippedError<This> | AsyncResult<ExtractValue<U>, InferError<This> | ExtractError<U> | ErrorType>
                  : never,
                ReturnType extends U
                  ? OuterResult<ExtractValue<U>, InferError<This> | ExtractError<U> | ErrorType>
                  : never
              >;
  }

  /**
   * Transforms the encapsulated error of a failed result using the `transform` callback into a new error.
   * This can be useful for instance to capture similar or related errors and treat them as a single higher-level error type
   * @param transform - callback function to transform the error of the result.
   * @returns new {@linkcode Result} instance with the transformed error.
   *
   * @example
   * transforming the error of a result
   * ```ts
   * declare const result: Result<number, ErrorA>;
   *
   * result.mapError((error) => new ErrorB(error.message)); // Result<number, ErrorB>
   * ```
   *
   * @category transformation
   */
  mapError<This extends AnyResult, NewError>(
    this: This,
    transform: (error: InferError<This>) => NewError,
  ): OuterResult<InferValue<This>, NewError> {
    if (this.success) {
      return this as unknown as OuterResult<InferValue<This>, NewError>;
    }

    return ResultFactory.error(transform(this._error)) as OuterResult<InferValue<This>, NewError>;
  }

  /**
   * Transforms a failed result using the `onFailure` callback into a successful result. Useful for falling back to
   * other scenarios when a previous operation fails.
   * The `onFailure` callback can also be a generator function or a function that
   * returns other {@link Result} or {@link AsyncResult} instances, which will be returned as-is (much like Array.flatMap).
   * After a recovery, logically, the result can only be a success. Therefore, the error type is set to `never`, unless
   * the `onFailure` callback returns a result-instance with another error type.
   *
   * @param onFailure - callback function to transform the error of the result. The callback can be async or a generator function as well.
   * @returns a new successful {@linkcode Result} instance or a new successful {@linkcode AsyncResult} instance
   * when the result represents a failure, or the original instance if it represents a success.
   *
   * > [!NOTE]
   * > Any exceptions that might be thrown inside the `onFailure` callback are not caught, so it is your responsibility
   * > to handle these exceptions. Please refer to `Result.recoverCatching` for a version that catches exceptions
   * > and encapsulates them in a failed result.
   *
   * @example
   * transforming the error into a value
   * Note: Since we recover after trying to persist in the database, we can assume that the `DbError` has been taken care
   * of and therefore it has been removed from the final result.
   * ```ts
   * declare function persistInDB(item: Item): Result<Item, DbError>;
   * declare function persistLocally(item: Item): Result<Item, IOError>;
   *
   * persistInDB(item).recover(() => persistLocally(item)); // Result<Item, IOError>
   * ```
   *
   * @category recovery
   */
  recover<This extends AnyResult, ReturnType, U = Awaited<ReturnType>>(
    this: This,
    onFailure: (error: InferError<This>) => ReturnType,
  ) {
    return (
      this.success
        ? isAsyncFn(onFailure)
          ? AsyncResult.ok(this._value)
          : this
        : ResultFactory.run(() => onFailure(this._error))
    ) as
      // Only success is possible when the error type is never.
      [InferError<This>] extends [never]
        ? IfReturnsAsync<ReturnType, SkippedSuccess<This> | AsyncResult<InferValue<This>, InferError<This>>, SkippedSuccess<This>>
        : // In case of a generator function callback...
          [ReturnType] extends [Generator | AsyncGenerator]
          ? IfGeneratorAsync<
              ReturnType,
              SkippedSuccess<This> | AsyncResult<
                InferGeneratorReturn<ReturnType> | InferValue<This>,
                InferGeneratorError<ReturnType>
              >,
              OuterResult<
                InferGeneratorReturn<ReturnType> | InferValue<This>,
                InferGeneratorError<ReturnType>
              >
            >
          : // In case of an async function callback...
            [ReturnType] extends [Promise<infer PValue>]
            ? PValue extends U
              ? SkippedSuccess<This> | AsyncResult<InferValue<This> | ExtractValue<U>, ExtractError<U>>
              : never
            : // In case of a regular function callback...
              IfReturnsAsync<
                ReturnType,
                ReturnType extends U
                  ? SkippedSuccess<This> | AsyncResult<InferValue<This> | ExtractValue<U>, ExtractError<U>>
                  : never,
                ReturnType extends U
                  ? OuterResult<InferValue<This> | ExtractValue<U>, ExtractError<U>>
                  : never
              >;
  }

  /**
   * Like `Result.recover` it transforms a failed result using the `onFailure` callback into a successful result.
   * In addition, it catches any exceptions that might be thrown inside the `onFailure` callback and encapsulates them
   * in a failed result.
   *
   * @param onFailure - callback function to transform the error of the result. The callback can be async or a generator function as well.
   * @param transformError - callback function to transform any potential caught error while recovering the result.
   * @returns a new successful {@linkcode Result} instance or a new successful {@linkcode AsyncResult} instance
   * when the result represents a failure, or the original instance if it represents a success.
   *
   * @category recovery
   */
  recoverCatching<
    This extends AnyResult,
    ReturnType,
    ErrorType = NativeError,
    U = Awaited<ReturnType>,
  >(
    this: This,
    onFailure: (error: InferError<This>) => ReturnType,
    transformError?: (err: unknown) => ErrorType,
  ) {
    return (
      this.success
        ? isAsyncFn(onFailure)
          ? AsyncResult.ok(this._value)
          : this
        : ResultFactory.try(() => onFailure(this._error), transformError as AnyFunction)
    ) as
      // Only success is possible when the error type is never.
      [InferError<This>] extends [never]
        ? IfReturnsAsync<ReturnType, SkippedSuccess<This> | AsyncResult<InferValue<This>, InferError<This>>, SkippedSuccess<This>>
        : // In case of a generator function callback...
          [ReturnType] extends [Generator | AsyncGenerator]
          ? IfGeneratorAsync<
              ReturnType,
              SkippedSuccess<This> | AsyncResult<
                InferGeneratorReturn<ReturnType> | InferValue<This>,
                InferGeneratorError<ReturnType> | ErrorType
              >,
              OuterResult<
                InferGeneratorReturn<ReturnType> | InferValue<This>,
                InferGeneratorError<ReturnType> | ErrorType
              >
            >
          : // In case of an async function callback...
            [ReturnType] extends [Promise<infer PValue>]
            ? PValue extends U
              ? SkippedSuccess<This> | AsyncResult<InferValue<This> | ExtractValue<U>, ExtractError<U> | ErrorType>
              : never
            : // In case of a regular function callback...
              IfReturnsAsync<
                ReturnType,
                ReturnType extends U
                  ? SkippedSuccess<This> | AsyncResult<InferValue<This> | ExtractValue<U>, ExtractError<U> | ErrorType>
                  : never,
                ReturnType extends U
                  ? OuterResult<InferValue<This> | ExtractValue<U>, ExtractError<U> | ErrorType>
                  : never
              >;
  }

  /**
   * Returns a string representation of the result.
   *
   * @category conversion
   */
  toString(): string {
    if (this.success) {
      return `Result.ok(${this._value})`;
    }

    return `Result.error(${this.error})`;
  }
}

/** Constructors, guards and combinators available through the public `Result` value. */
export class ResultFactory {
  /* c8 ignore next */
  private constructor() {}

  /**
   * Create a successful result for an operation with no return value.
   *
   * @category construction
   */
  static ok(): OuterResult.Ok<void>;
  /**
   * Create a successful result containing the supplied value.
   *
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const doubled = Result.ok(21).map(n => n * 2);
   * console.log(doubled.value); // 42
   * ```
   *
   * @category construction
   */
  static ok<Value>(value: Value): OuterResult.Ok<Value>;
  static ok(value?: unknown) {
    return new Result(value, undefined);
  }

  /**
   * Create a failure and preserve the string literal as its error type.
   *
   * @category construction
   */
  static error<const Err extends string>(error: Err): OuterResult.Error<Err>;
  /**
   * Create a failed result containing the supplied error.
   *
   * @example
   * ```ts
   * import { Result, TaggedError } from "@d4ario0/stdx";
   *
   * class Missing extends TaggedError("Missing")<{ id: string }> {}
   * const failure = Result.error(new Missing({ id: "42" }));
   * console.log(failure.error.id); // "42"
   * ```
   *
   * @category construction
   */
  static error<Err>(error: Err): OuterResult.Error<Err>;
  static error<Err>(error: Err): OuterResult.Error<Err> {
    return new Result(undefined as never, error);
  }

  /**
   * Check whether a value is a synchronous Result instance.
   *
   * @category inspection
   */
  static isResult(possibleResult: unknown): possibleResult is AnyOuterResult {
    return possibleResult instanceof Result;
  }

  /**
   * Check whether a value is an AsyncResult instance.
   *
   * @category inspection
   */
  static isAsyncResult(possibleAsyncResult: unknown): possibleAsyncResult is AnyAsyncResult {
    return possibleAsyncResult instanceof AsyncResult;
  }

  /**
   * @internal
   */
  static run(fn: AnyFunction): AnyResult | AnyAsyncResult {
    const returnValue = fn();

    if (isGenerator(returnValue) || isAsyncGenerator(returnValue)) {
      return ResultFactory.handleGenerator(returnValue);
    }

    if (isPromise(returnValue)) {
      return AsyncResult.fromPromise(returnValue);
    }

    return ResultFactory.isResult(returnValue) ? returnValue : ResultFactory.ok(returnValue);
  }

  /**
   * @internal
   */
  static allInternal(items: any[], opts: { catching: boolean }): AnyResult | AnyAsyncResult {
    const runner = opts.catching ? ResultFactory.try : ResultFactory.run;

    const flattened: Array<AnyResult | AnyAsyncResult> = [];

    let isAsync = items.some(isPromise);
    let hasFailure = false;

    for (const item of items) {
      if (isFunction(item)) {
        if (hasFailure) {
          continue;
        }

        const returnValue = runner(item as AnyFunction);

        if (ResultFactory.isResult(returnValue) && !returnValue.ok) {
          hasFailure = true;
          if (!isAsync) {
            return returnValue;
          }
        }

        if (ResultFactory.isAsyncResult(returnValue)) {
          isAsync = true;
        }

        flattened.push(returnValue);
      } else if (ResultFactory.isResult(item)) {
        if (!item.ok) {
          hasFailure = true;
          if (!isAsync) {
            return item;
          }
        }

        flattened.push(item);
      } else if (ResultFactory.isAsyncResult(item)) {
        isAsync = true;
        flattened.push(item);
      } else if (isPromise(item)) {
        isAsync = true;

        flattened.push(
          opts.catching ? AsyncResult.fromPromiseCatching(item) : AsyncResult.fromPromise(item),
        );
      } else {
        flattened.push(ResultFactory.ok(item));
      }
    }

    if (isAsync) {
      return new AsyncResult((resolve, reject) => {
        const asyncResults: AnyAsyncResult[] = [];
        const asyncIndexes: number[] = [];

        for (let i = 0; i < flattened.length; i++) {
          const item = flattened[i];
          if (ResultFactory.isAsyncResult(item)) {
            asyncResults.push(item);
            asyncIndexes.push(i);
          }
        }

        Promise.all(asyncResults)
          .then((resolvedResults) => {
            const merged = [...flattened] as AnyResult[];
            for (let i = 0; i < resolvedResults.length; i++) {
              merged[asyncIndexes[i]!] = resolvedResults[i]!;
            }

            const firstFailedResult = merged.find((resolvedResult) => !resolvedResult.ok);
            if (firstFailedResult) {
              resolve(firstFailedResult);
              return;
            }

            resolve(ResultFactory.ok(merged.map((result) => result.getOrNull())));
          })
          .catch((reason) => {
            // note: this should only happen when opts.catching is false
            reject(reason);
          });
      });
    }

    return ResultFactory.ok((flattened as AnyResult[]).map((result) => result.getOrNull()));
  }

  /**
   * Combine values, callbacks, promises and Results in input order. A synchronous failure
   * skips later callbacks. Already started asynchronous work is not cancelled.
   *
   * @returns A tuple of successes or the first failure in input order. Throws and promise
   * rejections propagate; use `Result.allCatching` to capture callback exceptions.
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * Result.all(Result.ok(1), () => 2); // Ok([1, 2])
   * ```
   *
   * @category composition
   */
  static all<Items extends any[], Unwrapped extends any[] = UnwrapList<Items>>(...items: Items) {
    return ResultFactory.allInternal(items, {
      catching: false,
    }) as ListContainsAsync<Items> extends true
      ? AsyncResult<ExtractValues<Unwrapped>, ExtractErrors<Unwrapped>[number]>
      : OuterResult<ExtractValues<Unwrapped>, ExtractErrors<Unwrapped>[number]>;
  }

  /**
   * Combine inputs as in `Result.all`, capturing thrown callback exceptions and plain
   * promise rejections as failed results. Existing AsyncResults retain their rejection behavior.
   *
   * @category composition
   */
  static allCatching<Items extends any[], Unwrapped extends any[] = UnwrapList<Items>>(
    ...items: Items
  ) {
    return ResultFactory.allInternal(items, {
      catching: true,
    }) as ListContainsAsync<Items> extends true
      ? AsyncResult<
          ExtractValues<Unwrapped>,
          ExtractErrors<Unwrapped>[number] | AccountForThrowing<Items>
        >
      : OuterResult<
          ExtractValues<Unwrapped>,
          ExtractErrors<Unwrapped>[number] | AccountForThrowing<Items>
        >;
  }

  /**
   * Create a function that runs the supplied operation through `Result.try` each time it is called.
   * Thrown exceptions and rejected promises become failures.
   *
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const parse = Result.wrap((text: string) => BigInt(text));
   * const result = parse("42");
   * if (result.ok) console.log(result.value); // 42n
   * ```
   *
   * @category construction
   */
  static wrap<Fn extends AnyAsyncFunction, ErrorType = NativeError>(
    fn: Fn,
    transformError?: (error: unknown) => ErrorType,
  ): (...args: Parameters<Fn>) => AsyncResult<Awaited<ReturnType<Fn>>, ErrorType>;
  /**
   * Create a function that runs the supplied operation through `Result.try` each time it is called.
   * Thrown exceptions and rejected promises become failures.
   *
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const parse = Result.wrap((text: string) => BigInt(text));
   * const result = parse("42");
   * if (result.ok) console.log(result.value); // 42n
   * ```
   *
   * @category construction
   */
  static wrap<Fn extends AnyFunction, ErrorType = NativeError>(
    fn: Fn,
    transformError?: (error: unknown) => ErrorType,
  ): (...args: Parameters<Fn>) => OuterResult<ReturnType<Fn>, ErrorType>;
  static wrap(
    fn: AnyFunction | AnyAsyncFunction,
    transformError?: (error: unknown) => AnyValue,
  ): AnyFunction {
    return function wrapped(...args: any[]) {
      return ResultFactory.try(() => fn(...args), transformError!);
    };
  }

  /**
   * Run a callback and turn thrown exceptions or rejected promises into failures.
   * Returned Results retain their success or failure rather than being nested.
   *
   * @param transform - Convert the caught cause into a domain error. Without a mapper,
   * non-Error causes are wrapped in an `Error` with the original `cause`.
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const parsed = Result.try(() => BigInt("not a number"), () => "invalid integer");
   * if (!parsed.ok) console.log(parsed.error); // "invalid integer"
   * ```
   *
   * @category construction
   */
  static try<R extends Generator | AsyncGenerator>(
    fn: () => R,
  ): IfGeneratorAsync<
    R,
    AsyncResult<InferGeneratorReturn<R>, InferGeneratorError<R> | NativeError>,
    OuterResult<InferGeneratorReturn<R>, InferGeneratorError<R> | NativeError>
  >;
  /**
   * Run a callback and turn thrown exceptions or rejected promises into failures.
   * Returned Results retain their success or failure rather than being nested.
   *
   * @param transform - Convert the caught cause into a domain error. Without a mapper,
   * non-Error causes are wrapped in an `Error` with the original `cause`.
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const parsed = Result.try(() => BigInt("not a number"), () => "invalid integer");
   * if (!parsed.ok) console.log(parsed.error); // "invalid integer"
   * ```
   *
   * @category construction
   */
  static try<R extends Generator | AsyncGenerator, ErrorType extends AnyValue>(
    fn: () => R,
    transform: (error: unknown) => ErrorType,
  ): IfGeneratorAsync<
    R,
    AsyncResult<InferGeneratorReturn<R>, InferGeneratorError<R> | ErrorType>,
    OuterResult<InferGeneratorReturn<R>, InferGeneratorError<R> | ErrorType>
  >;
  /**
   * Run a callback and turn thrown exceptions or rejected promises into failures.
   * Returned Results retain their success or failure rather than being nested.
   *
   * @param transform - Convert the caught cause into a domain error. Without a mapper,
   * non-Error causes are wrapped in an `Error` with the original `cause`.
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const parsed = Result.try(() => BigInt("not a number"), () => "invalid integer");
   * if (!parsed.ok) console.log(parsed.error); // "invalid integer"
   * ```
   *
   * @category construction
   */
  static try<Fn extends AnyAsyncFunction<AnyResult>, R = Awaited<ReturnType<Fn>>>(
    fn: Fn,
  ): AsyncResult<InferValue<R>, InferError<R> | NativeError>;
  /**
   * Run a callback and turn thrown exceptions or rejected promises into failures.
   * Returned Results retain their success or failure rather than being nested.
   *
   * @param transform - Convert the caught cause into a domain error. Without a mapper,
   * non-Error causes are wrapped in an `Error` with the original `cause`.
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const parsed = Result.try(() => BigInt("not a number"), () => "invalid integer");
   * if (!parsed.ok) console.log(parsed.error); // "invalid integer"
   * ```
   *
   * @category construction
   */
  static try<Fn extends AnyFunction<AnyResult>, R = ReturnType<Fn>>(
    fn: Fn,
  ): OuterResult<InferValue<R>, InferError<R> | NativeError>;
  /**
   * Run a callback and turn thrown exceptions or rejected promises into failures.
   * Returned Results retain their success or failure rather than being nested.
   *
   * @param transform - Convert the caught cause into a domain error. Without a mapper,
   * non-Error causes are wrapped in an `Error` with the original `cause`.
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const parsed = Result.try(() => BigInt("not a number"), () => "invalid integer");
   * if (!parsed.ok) console.log(parsed.error); // "invalid integer"
   * ```
   *
   * @category construction
   */
  static try<ReturnType extends AnyPromise>(
    fn: () => ReturnType,
  ): AsyncResult<Awaited<ReturnType>, NativeError>;
  /**
   * Run a callback and turn thrown exceptions or rejected promises into failures.
   * Returned Results retain their success or failure rather than being nested.
   *
   * @param transform - Convert the caught cause into a domain error. Without a mapper,
   * non-Error causes are wrapped in an `Error` with the original `cause`.
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const parsed = Result.try(() => BigInt("not a number"), () => "invalid integer");
   * if (!parsed.ok) console.log(parsed.error); // "invalid integer"
   * ```
   *
   * @category construction
   */
  static try<ReturnType>(fn: () => ReturnType): OuterResult<ReturnType, NativeError>;
  /**
   * Run a callback and turn thrown exceptions or rejected promises into failures.
   * Returned Results retain their success or failure rather than being nested.
   *
   * @param transform - Convert the caught cause into a domain error. Without a mapper,
   * non-Error causes are wrapped in an `Error` with the original `cause`.
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const parsed = Result.try(() => BigInt("not a number"), () => "invalid integer");
   * if (!parsed.ok) console.log(parsed.error); // "invalid integer"
   * ```
   *
   * @category construction
   */
  static try<R extends AnyResult, E extends AnyValue>(
    fn: () => Promise<R>,
    transform: (error: unknown) => E,
  ): AsyncResult<InferValue<R>, InferError<R> | E>;
  /**
   * Run a callback and turn thrown exceptions or rejected promises into failures.
   * Returned Results retain their success or failure rather than being nested.
   *
   * @param transform - Convert the caught cause into a domain error. Without a mapper,
   * non-Error causes are wrapped in an `Error` with the original `cause`.
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const parsed = Result.try(() => BigInt("not a number"), () => "invalid integer");
   * if (!parsed.ok) console.log(parsed.error); // "invalid integer"
   * ```
   *
   * @category construction
   */
  static try<R extends AnyResult, E extends AnyValue>(
    fn: () => R,
    transform: (error: unknown) => E,
  ): OuterResult<InferValue<R>, InferError<R> | E>;
  /**
   * Run a callback and turn thrown exceptions or rejected promises into failures.
   * Returned Results retain their success or failure rather than being nested.
   *
   * @param transform - Convert the caught cause into a domain error. Without a mapper,
   * non-Error causes are wrapped in an `Error` with the original `cause`.
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const parsed = Result.try(() => BigInt("not a number"), () => "invalid integer");
   * if (!parsed.ok) console.log(parsed.error); // "invalid integer"
   * ```
   *
   * @category construction
   */
  static try<ReturnType extends AnyPromise, ErrorType extends AnyValue>(
    fn: () => ReturnType,
    transform: (error: unknown) => ErrorType,
  ): AsyncResult<Awaited<ReturnType>, ErrorType>;
  /**
   * Run a callback and turn thrown exceptions or rejected promises into failures.
   * Returned Results retain their success or failure rather than being nested.
   *
   * @param transform - Convert the caught cause into a domain error. Without a mapper,
   * non-Error causes are wrapped in an `Error` with the original `cause`.
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const parsed = Result.try(() => BigInt("not a number"), () => "invalid integer");
   * if (!parsed.ok) console.log(parsed.error); // "invalid integer"
   * ```
   *
   * @category construction
   */
  static try<ReturnType, ErrorType extends AnyValue>(
    fn: () => ReturnType,
    transform: (error: unknown) => ErrorType,
  ): OuterResult<ReturnType, ErrorType>;
  static try(fn: AnyFunction | AnyAsyncFunction, transform?: (error: unknown) => any) {
    try {
      const returnValue = fn();

      if (isGenerator(returnValue)) {
        return ResultFactory.handleGenerator(returnValue);
      }

      if (isAsyncGenerator(returnValue)) {
        const asyncResult = ResultFactory.handleGenerator(returnValue) as AnyAsyncResult;
        return AsyncResult.fromPromiseCatching(asyncResult, transform);
      }

      if (isPromise(returnValue)) {
        return AsyncResult.fromPromiseCatching(returnValue, transform);
      }

      return ResultFactory.isResult(returnValue) ? returnValue : ResultFactory.ok(returnValue);
    } catch (caughtError: unknown) {
      return ResultFactory.error(caught(caughtError, transform));
    }
  }

  /**
   * Utility method to transform an async function to an {@linkcode AsyncResult} instance. Useful when you want to
   * immediately chain operations after calling an async function/method that returns a Result.
   *
   * @param fn - the async callback function that returns a literal value or a {@linkcode Result} or {@linkcode AsyncResult} instance.
   *
   * @returns a new {@linkcode AsyncResult} instance.
   *
   * > [!NOTE]
   * > Any exceptions that might be thrown are not caught, so it is your responsibility
   * > to handle these exceptions. Please refer to `Result.fromAsyncCatching` for a version that catches exceptions
   * > and encapsulates them in a failed result.
   *
   * @example
   * basic usage
   *
   * ```ts
   * type Db = { query(sql: string, params: unknown[]): Promise<{ name: string } | undefined> };
   *
   * function findUserById(db: Db, id: string) {
   *   return Result.fromAsync(async () => {
   *     const user = await db.query("SELECT * FROM users WHERE id = ?", [id]);
   *     return user ? Result.ok(user) : Result.error("NotFound" as const);
   *   });
   * }
   *
   * const displayName = (db: Db) => findUserById(db, "123").fold(user => user.name, () => "Unknown User");
   * ```
   *
   * @category conversion
   */
  static fromAsync<T>(fn: () => Promise<T>): AsyncResult<ExtractValue<T>, ExtractError<T>>;
  /**
   * Utility method to transform a Promise, that holds a literal value or
   * a {@linkcode Result} or {@linkcode AsyncResult} instance, into an {@linkcode AsyncResult} instance. Useful when you want to immediately chain operations
   * after calling an async function.
   *
   * @param value - a Promise that holds a literal value or a {@linkcode Result} or {@linkcode AsyncResult} instance.
   *
   * @returns a new {@linkcode AsyncResult} instance.
   *
   * > [!NOTE]
   * > Any exceptions that might be thrown are not caught, so it is your responsibility
   * > to handle these exceptions. Please refer to `Result.fromAsyncCatching` for a version that catches exceptions
   * > and encapsulates them in a failed result.
   *
   * @example
   * basic usage
   *
   * ```ts
   * declare function someAsyncOperation(): Promise<Result<number, Error>>;
   *
   * // without 'Result.fromAsync'
   * const result = (await someAsyncOperation()).map((value) => value * 2); // Result<number, Error>
   *
   * // with 'Result.fromAsync'
   * const asyncResult = Result.fromAsync(someAsyncOperation()).map((value) => value * 2); // AsyncResult<number, Error>
   * ```
   *
   * @category conversion
   */
  static fromAsync<T>(value: Promise<T>): AsyncResult<ExtractValue<T>, ExtractError<T>>;
  static fromAsync(valueOrFn: AnyPromise | AnyAsyncFunction) {
    return ResultFactory.run(typeof valueOrFn === "function" ? valueOrFn : () => valueOrFn);
  }

  /**
   * Similar to `Result.fromAsync` this method transforms an async callback function into an {@linkcode AsyncResult} instance.
   * In addition, it catches any exceptions that might be thrown during the operation and encapsulates them in a failed result.
   *
   * @category conversion
   */
  static fromAsyncCatching<T, ErrorType = NativeError>(
    fn: () => Promise<T>,
    transformError?: (err: unknown) => ErrorType,
  ): AsyncResult<ExtractValue<T>, ExtractError<T> | ErrorType>;
  /**
   * Similar to `Result.fromAsync` this method transforms a Promise into an {@linkcode AsyncResult} instance.
   * In addition, it catches any exceptions that might be thrown during the operation and encapsulates them in a failed result.
   *
   * @category conversion
   */
  static fromAsyncCatching<T, ErrorType = NativeError>(
    value: Promise<T>,
    transformError?: (err: unknown) => ErrorType,
  ): AsyncResult<ExtractValue<T>, ExtractError<T> | ErrorType>;
  static fromAsyncCatching(
    valueOrFn: AnyPromise | AnyAsyncFunction,
    transformError?: (err: unknown) => any,
  ) {
    return ResultFactory.try(
      typeof valueOrFn === "function" ? valueOrFn : () => valueOrFn,
      transformError as AnyFunction,
    );
  }

  private static handleGenerator(it: Generator | AsyncGenerator) {
    function handleResult(result: AnyResult) {
      if (!result.ok) {
        return iterate(it.return(result));
      }

      return iterate(it.next(result.value));
    }

    function handleStep(step: IteratorResult<unknown>): AnyResult | Promise<AnyResult> {
      if (step.done) {
        if (step.value instanceof Result || step.value instanceof AsyncResult) {
          return step.value;
        }

        return ResultFactory.ok(step.value);
      }

      if (step.value instanceof Result) {
        return handleResult(step.value);
      }

      if (step.value instanceof AsyncResult) {
        return step.value.then(handleResult);
      }

      return iterate(it.next(step.value)); // unlikely to happen, but just in case
    }

    function iterate(iteratorResult: IteratorResult<unknown> | Promise<IteratorResult<unknown>>) {
      return isPromise(iteratorResult)
        ? iteratorResult.then(handleStep)
        : handleStep(iteratorResult);
    }

    const result = iterate(it.next())!;

    return isPromise(result) ? AsyncResult.fromPromise(result) : result;
  }

  /**
   * Executes the given `fn` (async) generator function and encapsulates the returned value or error as a Result.
   * This method is often used once as entry point to run a specific flow. The reason for this is that nested generator functions or calls to other functions that return results are supported.
   *
   * @param self - optional `this` context to bind the generator function to.
   * @param fn - generator function with code to execute. Can be synchronous or asynchronous.
   * @returns a new {@linkcode Result} or {@linkcode AsyncResult} instance depending on the provided callback fn.
   *
   * @example
   * basic usage
   * ```ts
   * import { Result, type AsyncResult } from "@d4ario0/stdx";
   *
   * type Order = { ship(): Result<Date, "AlreadyShipped"> };
   *
   * const ship = (getOrderById: (id: string) => AsyncResult<Order, "NotFound">) => Result.gen(async function* () {
   *   const order = yield* getOrderById("123");
   *   const arrival = yield* order.ship();
   *   return `Shipped, arriving on ${arrival.toDateString()}`;
   * }); // AsyncResult<string, "NotFound" | "AlreadyShipped">
   * ```
   *
   * @example
   * this context
   * ```ts
   * class MyClass {
   *   someValue = 12;
   *
   *   someMethod() {
   *     return Result.gen(this, function* () {
   *       const otherValue = yield* Result.ok(8);
   *       return `The sum is ${this.someValue + otherValue}`;
   *     });
   *   }
   * }
   * ```
   *
   * @category composition
   */
  static gen<T extends Generator | AsyncGenerator>(
    fn: () => T,
  ): IfGeneratorAsync<
    T,
    AsyncResult<InferGeneratorReturn<T>, InferGeneratorError<T>>,
    OuterResult<InferGeneratorReturn<T>, InferGeneratorError<T>>
  >;
  /**
   * Run the generator with `self` bound as its `this` value.
   *
   * @category composition
   */
  static gen<T extends Generator | AsyncGenerator, This>(
    self: This,
    fn: (this: This) => T,
  ): IfGeneratorAsync<
    T,
    AsyncResult<InferGeneratorReturn<T>, InferGeneratorError<T>>,
    OuterResult<InferGeneratorReturn<T>, InferGeneratorError<T>>
  >;
  /**
   * Run an existing generator, stopping at the first delegated failure.
   *
   * @category composition
   */
  static gen<T extends Generator | AsyncGenerator>(
    generator: T,
  ): IfGeneratorAsync<
    T,
    AsyncResult<InferGeneratorReturn<T>, InferGeneratorError<T>>,
    OuterResult<InferGeneratorReturn<T>, InferGeneratorError<T>>
  >;
  static gen<T extends Generator | AsyncGenerator>(generatorOrSelfOrFn: unknown, fn?: () => T) {
    const it =
      isGenerator(generatorOrSelfOrFn) || isAsyncGenerator(generatorOrSelfOrFn)
        ? generatorOrSelfOrFn
        : typeof generatorOrSelfOrFn === "function"
          ? generatorOrSelfOrFn()
          : fn?.apply(generatorOrSelfOrFn);
    return ResultFactory.handleGenerator(it);
  }

  /**
   * Define a function whose body is a (async) generator, as a shorthand for
   * `(...args) => Result.gen(function* () { ... })`. Pass a name first, or omit it and the
   * generator's own name is used. The name becomes the function's `name` and is available inside
   * the body as `this.name`.
   *
   * @example
   * ```ts
   * import { Result } from "@d4ario0/stdx";
   *
   * const divide = Result.fn("divide")(function* (a: number, b: number) {
   *   if (b === 0) return yield* Result.error("DivisionByZero" as const);
   *   return a / b;
   * });
   * divide(4, 2); // Result<number, "DivisionByZero">
   *
   * const half = Result.fn(function* half(n: number) { return n / 2; }); // half.name === "half"
   *
   * const parse = Result.fn("Config.parse")(function* (text: string) {
   *   return yield* Result.error(`${this.name}: bad input` as const);
   * });
   * ```
   *
   * @category composition
   */
  static fn<Args extends unknown[], T extends Generator | AsyncGenerator>(
    body: (this: { readonly name: string }, ...args: Args) => T,
  ): FnResult<Args, T>;
  static fn(name: string): <Args extends unknown[], T extends Generator | AsyncGenerator>(
    body: (this: { readonly name: string }, ...args: Args) => T,
  ) => FnResult<Args, T>;
  static fn(nameOrBody: string | ((...args: any[]) => Generator | AsyncGenerator)): any {
    const define =
      (name: string | undefined) =>
      (body: (this: { readonly name: string }, ...args: any[]) => Generator | AsyncGenerator) => {
        const context = Object.freeze({ name: name ?? body.name });
        const wrapped = (...args: unknown[]) => ResultFactory.handleGenerator(body.apply(context, args));
        Object.defineProperty(wrapped, "name", { value: context.name, configurable: true });
        return wrapped;
      };
    return typeof nameOrBody === "string" ? define(nameOrBody) : define(undefined)(nameOrBody);
  }

  /**
   * Similar to `Result.gen` this method transforms the given generator function into a {@linkcode Result} or {@linkcode AsyncResult}
   * depending on whether the generator function contains async operations or not.
   * In addition, it catches any exceptions that might be thrown during any operation and encapsulates them in a failed result.
   *
   * @category composition
   */
  static genCatching<T extends Generator | AsyncGenerator, ErrorType = NativeError>(
    generator: T,
    transformError?: (error: unknown) => ErrorType,
  ): IfGeneratorAsync<
    T,
    AsyncResult<InferGeneratorReturn<T>, InferGeneratorError<T> | ErrorType>,
    OuterResult<InferGeneratorReturn<T>, InferGeneratorError<T> | ErrorType>
  >;
  /**
   * Run a generator function and capture exceptions as failures.
   *
   * @category composition
   */
  static genCatching<T extends Generator | AsyncGenerator, ErrorType = NativeError>(
    fn: () => T,
    transformError?: (error: unknown) => ErrorType,
  ): IfGeneratorAsync<
    T,
    AsyncResult<InferGeneratorReturn<T>, InferGeneratorError<T> | ErrorType>,
    OuterResult<InferGeneratorReturn<T>, InferGeneratorError<T> | ErrorType>
  >;
  /**
   * Bind `self` as the generator context and capture exceptions as failures.
   *
   * @category composition
   */
  static genCatching<T extends Generator | AsyncGenerator, This, ErrorType = NativeError>(
    self: This,
    fn: (this: This) => T,
    transformError?: (error: unknown) => ErrorType,
  ): IfGeneratorAsync<
    T,
    AsyncResult<InferGeneratorReturn<T>, InferGeneratorError<T> | ErrorType>,
    OuterResult<InferGeneratorReturn<T>, InferGeneratorError<T> | ErrorType>
  >;
  static genCatching(
    generatorOrSelfOrFn: unknown,
    transformValueOrError?: Function,
    transformError?: Function,
  ) {
    const isGen = isGenerator(generatorOrSelfOrFn) || isAsyncGenerator(generatorOrSelfOrFn);

    const self =
      typeof generatorOrSelfOrFn === "function" || isGen ? undefined : generatorOrSelfOrFn;
    const tValue =
      typeof generatorOrSelfOrFn === "function" ? generatorOrSelfOrFn : transformValueOrError!;
    const tError =
      typeof generatorOrSelfOrFn === "function" || isGen ? transformValueOrError : transformError;

    const failure = (cause: unknown) => caught(cause, tError as AnyFunction | undefined);

    try {
      const it = isGen ? generatorOrSelfOrFn : self ? tValue.apply(generatorOrSelfOrFn) : tValue();
      const result = ResultFactory.handleGenerator(it);

      if (ResultFactory.isAsyncResult(result)) {
        return result.catch((error) => AsyncResult.error(failure(error))) as any;
      }

      return result as any;
    } catch (error: unknown) {
      return ResultFactory.error(failure(error)) as any;
    }
  }

  /**
   * Narrow a result to success.
   *
   * @throws `Error` if the result is a failure.
   *
   * @category assertions
   */
  static assertOk<Value>(
    result: OuterResult<Value, any>,
  ): asserts result is OuterResult<Value, never> {
    if (!result.ok) {
      throw new Error("Expected a successful result, but got an error instead");
    }
  }

  /**
   * Narrow a result to failure.
   *
   * @throws `Error` if the result is a success.
   *
   * @category assertions
   */
  static assertError<Err>(
    result: OuterResult<any, Err>,
  ): asserts result is OuterResult<never, Err> {
    if (result.ok) {
      throw new Error("Expected a failed result, but got a value instead");
    }
  }

  /**
   * @internal
   */
  static [Symbol.hasInstance](instance: unknown): boolean {
    return instance instanceof Result;
  }
}
