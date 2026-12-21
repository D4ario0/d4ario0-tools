/**
 * Batch, deduplicate and pair synchronous iterables or transform and collect streams of Results.
 * Callback exceptions become `Panic`. {@link collectResult} stops at the first `Err`;
 * {@link partitionResult} collects all failures and {@link filterMap} skips failed items.
 *
 * @example
 * ```ts
 * import { Iter, Num } from "@d4ario0/stdx";
 *
 * const numbers = Iter.collectResult(
 *   Iter.mapOk(["1", "2"].map(Num.parseInteger), n => n * 2),
 * ).getOrThrow();
 * // [2, 4]
 * ```
 *
 * @module
 */

import { guard } from "../_internal/guard.ts";
import { chunkSize, InvalidChunkSize } from "../_internal/chunk.ts";
export { InvalidChunkSize };
import * as iter from "../_internal/iter.ts";
import { Result } from "../Result.ts";

/**
 * Lazily transform plain items and yield only successful values. Each callback
 * `Err` skips one item. The index counts all inputs, including skipped items.
 * @example
 * ```ts
 * [...Iter.filterMap(["2", "bad", "3"], Num.parseInteger)]; // [2, 3]
 * ```
 * @category transformation
 */
export function filterMap<T, U, E>(
  v: Iterable<T>,
  f: (item: T, index: number) => Result<U, E>,
): Generator<U, void, undefined> {
  return iter.filterMap("Iter.filterMap callback", v, f);
}

/**
 * Lift plain values into an infallible stream of `Ok`, to feed the Result-aware functions.
 *
 * @param v - Any iterable.
 * @example
 * ```ts
 * [...Iter.ok([1, 2])]; // [Ok(1), Ok(2)]
 * ```
 * @category construction
 */
export function* ok<T>(v: Iterable<T>): Generator<Result<T, never>, void, undefined> {
  for (const x of v) yield Result.ok(x) as Result<T, never>;
}

/**
 * Collect every `Ok` into an array, or return the first `Err` and stop pulling from the source.
 *
 * For an array or tuple of Results use `Result.all`, which also preserves tuple types. This is
 * the lazy, `Iterable`-typed counterpart for streams.
 *
 * @param v - A fallible stream.
 * @returns `Ok` with all values, or the first `Err`.
 * @example
 * ```ts
 * Iter.collectResult(Iter.ok([1, 2, 3])).getOrThrow(); // [1, 2, 3]
 * ```
 * @category consumption
 */
export const collectResult = <T, E>(v: Iterable<Result<T, E>>): Result<T[], E> => {
  const out: T[] = [];
  for (const r of v) {
    if (!r.ok) return r;
    out.push(r.value);
  }
  return Result.ok(out);
};

/**
 * Split into `[oks, errors]` in input order, draining the whole source: unlike
 * {@link collectResult}, an `Err` does not stop it. For streams whose errors are per item (a
 * batch of records), not terminal.
 *
 * @param v - A stream of Results.
 * @example
 * ```ts
 * Iter.partitionResult([Result.ok(1), Result.error("a"), Result.ok(2)]); // [[1, 2], ["a"]]
 * ```
 * @category consumption
 */
export const partitionResult = <T, E>(v: Iterable<Result<T, E>>): [T[], E[]] => {
  const oks: T[] = [];
  const errors: E[] = [];
  for (const r of v) {
    if (!r.ok) errors.push(r.error);
    else oks.push(r.value);
  }
  return [oks, errors];
};

/**
 * Transform each `Ok`. The first `Err` is passed through and ends the stream.
 *
 * @param v - A fallible stream.
 * @param f - Maps a success value. A throw is a defect and becomes a `Panic`.
 * @example
 * ```ts
 * Iter.collectResult(Iter.mapOk(Iter.ok([1, 2]), n => n * 10)).getOrThrow(); // [10, 20]
 * ```
 * @category combinators
 */
export function* mapOk<T, U, E>(
  v: Iterable<Result<T, E>>,
  f: (t: T) => U,
): Generator<Result<U, E>, void, undefined> {
  for (const r of v) {
    if (!r.ok) return yield r;
    yield Result.ok(guard("Iter.mapOk callback", () => f(r.value))) as Result<U, E>;
  }
}

/**
 * Transform the error of the `Err` that ends the stream; successes pass through untouched.
 *
 * @param v - A fallible stream.
 * @param f - Maps the error, for example to translate a lower-level error into your own.
 * @example
 * ```ts
 * const labelled = Iter.mapError(["x"].map(Num.parseInteger), e => new Error("bad number", { cause: e }));
 * ```
 * @category combinators
 */
export function* mapError<T, E, E2>(
  v: Iterable<Result<T, E>>,
  f: (e: E) => E2,
): Generator<Result<T, E2>, void, undefined> {
  for (const r of v) {
    if (!r.ok) return yield Result.error(guard("Iter.mapError callback", () => f(r.error))) as Result<T, E2>;
    yield r;
  }
}

/**
 * Chain a fallible step onto each `Ok`. The first `Err`, from the source or from `f`, ends the stream.
 *
 * @param v - A fallible stream.
 * @param f - Returns a `Result` for each success value.
 * @example
 * ```ts
 * const halved = Iter.andThen(Iter.ok([2, 4, 5]), (n) =>
 *   n % 2 === 0 ? Result.ok(n / 2) : Result.error("odd"));
 * // Ok(1), Ok(2), Err("odd")
 * ```
 * @category combinators
 */
export function* andThen<T, U, E, E2>(
  v: Iterable<Result<T, E>>,
  f: (t: T) => Result<U, E2>,
): Generator<Result<U, E | E2>, void, undefined> {
  for (const r of v) {
    if (!r.ok) return yield r;
    const next = guard("Iter.andThen callback", () => f(r.value));
    yield next;
    if (!next.ok) return;
  }
}

/**
 * Run a side effect on each `Ok`, passing everything through unchanged. Ends after the first `Err`.
 *
 * @param v - A fallible stream.
 * @param f - Called with each success value.
 * @example
 * ```ts
 * Iter.collectResult(Iter.tap(Iter.ok([1, 2]), n => console.log(n))).getOrThrow(); // logs 1, 2
 * ```
 * @category combinators
 */
export function* tap<T, E>(
  v: Iterable<Result<T, E>>,
  f: (t: T) => void,
): Generator<Result<T, E>, void, undefined> {
  for (const r of v) {
    if (r.ok) guard("Iter.tap callback", () => f(r.value));
    yield r;
    if (!r.ok) return;
  }
}

/**
 * Group `Ok` values into arrays of `n`; the last group may be shorter. On `Err`, the partial
 * group is dropped and the `Err` is yielded: the stream failed, so it is not a clean boundary.
 *
 * @param v - A fallible stream.
 * @param n - Group size, a positive integer. Invalid sizes return an error before iteration.
 * @example
 * ```ts
 * Iter.collectResult(Iter.chunk(Iter.ok([1, 2, 3]), 2).getOrThrow()).getOrThrow(); // [[1, 2], [3]]
 * ```
 * @category combinators
 */
export function chunk<T,E>(v: Iterable<Result<T,E>>, n: number) {
  const checked = chunkSize(n);
  return checked.ok ? Result.ok(chunkResults(v, checked.value)) : checked;
}

function* chunkResults<T, E>(
  v: Iterable<Result<T, E>>,
  n: number,
): Generator<Result<T[], E>, void, undefined> {
  let buf: T[] = [];
  for (const r of v) {
    if (!r.ok) return yield r;
    buf.push(r.value);
    if (buf.length === n) {
      yield Result.ok(buf);
      buf = [];
    }
  }
  if (buf.length > 0) yield Result.ok(buf);
}

/**
 * Batch plain values lazily.
 *
 * @param v - Any iterable.
 * @param n - Batch size, a positive integer. Invalid sizes return an error before iteration.
 * @example
 * ```ts
 * [...Iter.chunkValues([1, 2, 3, 4, 5], 2).getOrThrow()]; // [[1, 2], [3, 4], [5]]
 * ```
 * @category combinators
 */
export function chunkValues<T>(v: Iterable<T>, n: number) {
  const checked = chunkSize(n);
  return checked.ok ? Result.ok(batches(v, checked.value)) : checked;
}

function* batches<T>(v: Iterable<T>, n: number): Generator<T[]> {
  let batch: T[] = [];
  for (const item of v) {
    batch.push(item);
    if (batch.length === n) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length) yield batch;
}

/**
 * Yield the first item for each key and skip later items with the same key.
 * Remembers one key per distinct value, so memory grows with the number of distinct keys.
 *
 * @param v - Any iterable.
 * @param key - Receives the item and its index.
 * @example
 * ```ts
 * [...Iter.uniqueBy(["apple", "avocado", "banana"], s => s[0])]; // ["apple", "banana"]
 * ```
 * @category combinators
 */
export function uniqueBy<T, K>(
  v: Iterable<T>, key: (item: T, index: number) => K,
): Generator<T> {
  return iter.uniqueBy("Iter.uniqueBy", v, key);
}

/**
 * Pair items from two iterables until either ends. The left source is read first, so it can be
 * read one item further than the right.
 *
 * @param v - The left iterable.
 * @param other - The right iterable.
 * @param f - Combines one item from each side.
 * @example
 * ```ts
 * [...Iter.zipWith([1, 2, 3], ["a", "b"], (n, s) => s + n)]; // ["a1", "b2"]
 * ```
 * @category combinators
 */
export function zipWith<T, U, R>(
  v: Iterable<T>, other: Iterable<U>, f: (a: T, b: U, index: number) => R,
): Generator<R> {
  return iter.zipWith("Iter.zipWith", v, other, f);
}
