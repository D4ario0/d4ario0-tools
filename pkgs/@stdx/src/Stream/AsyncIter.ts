/**
 * Transform, combine and collect synchronous or asynchronous sources, including readable streams.
 * Generators pull on demand. Ending iteration early closes upstream iterators. Callback exceptions
 * and rejections become `Panic`; errors from the source propagate unchanged.
 *
 * {@link collectResult} stops at the first `Err`; {@link partitionResult} collects all failures
 * and {@link filterMap} skips failed items.
 *
 * @example
 * ```ts
 * import { AsyncIter } from "@d4ario0/stdx";
 *
 * const doubled = AsyncIter.map([1, 2, 3], async n => n * 2);
 * await AsyncIter.collect(doubled); // [2, 4, 6]
 * ```
 *
 * @module
 */

import { guard, guardAsync } from "../_internal/guard.ts";
import { chunkSize, InvalidChunkSize } from "../_internal/chunk.ts";
export { InvalidChunkSize };
import { AsyncResult, Result } from "../Result.ts";

/**
 * Anything `for await` accepts: an async iterable (including `ReadableStream`) or a sync iterable.
 *
 * @category types
 */
export type Source<T> = AsyncIterable<T> | Iterable<T>;

const open = <T>(v: Source<T>): AsyncIterator<T> =>
  Symbol.asyncIterator in Object(v)
    ? (v as AsyncIterable<T>)[Symbol.asyncIterator]()
    : (async function* () {
        yield* v as Iterable<T>;
      })();

// -- plain ---------------------------------------------------------------

/**
 * Transform each item. The callback may be async; items are processed one at a time, in order.
 *
 * @param v - The source.
 * @param f - Receives the item and its index.
 * @example
 * ```ts
 * await AsyncIter.collect(AsyncIter.map([1, 2, 3], async n => n * 2)); // [2, 4, 6]
 * ```
 * @category combinators
 */
export async function* map<T, U>(
  v: Source<T>,
  f: (t: T, index: number) => U | Promise<U>,
): AsyncGenerator<U, void, undefined> {
  let i = 0;
  for await (const x of v) yield await guardAsync("AsyncIter.map callback", () => f(x, i++));
}

/**
 * Keep the items for which the predicate is true. The predicate may be async.
 *
 * @param v - The source.
 * @param p - Receives the item and its index.
 * @example
 * ```ts
 * await AsyncIter.collect(AsyncIter.filter([1, 2, 3, 4], n => n % 2 === 0)); // [2, 4]
 * ```
 * @category combinators
 */
export async function* filter<T>(
  v: Source<T>,
  p: (t: T, index: number) => boolean | Promise<boolean>,
): AsyncGenerator<T, void, undefined> {
  let i = 0;
  for await (const x of v) if (await guardAsync("AsyncIter.filter predicate", () => p(x, i++))) yield x;
}

/**
 * Lazily transform plain items and yield only successful values. Each callback
 * `Err` skips one item. The index counts all inputs, including skipped items.
 * @example
 * ```ts
 * await AsyncIter.collect(AsyncIter.filterMap(["2", "bad", "3"], Num.parseInteger)); // [2, 3]
 * ```
 * @category transformation
 */
export async function* filterMap<T, U, E>(
  v: Source<T>,
  f: (item: T, index: number) => Result<U, E> | Promise<Result<U, E>>,
): AsyncGenerator<U, void, undefined> {
  let i = 0;
  for await (const item of v) {
    const result = await guardAsync("AsyncIter.filterMap callback", () => f(item, i++));
    if (result.ok) yield result.value;
  }
}

/**
 * Run a side effect on each item, passing it through unchanged. The effect may be async and is
 * awaited before the item is yielded.
 *
 * @param v - The source.
 * @param f - Receives the item and its index.
 * @example
 * ```ts
 * const seen = await AsyncIter.collect(AsyncIter.tap([1, 2], n => console.log("saw", n))); // logs, then [1, 2]
 * ```
 * @category combinators
 */
export async function* tap<T>(
  v: Source<T>,
  f: (t: T, index: number) => void | Promise<void>,
): AsyncGenerator<T, void, undefined> {
  let i = 0;
  for await (const x of v) {
    await guardAsync("AsyncIter.tap callback", () => f(x, i++));
    yield x;
  }
}

/**
 * The first `n` items, then stop and close the source. Never pulls an `n + 1`th item, and
 * `n <= 0` does not touch the source at all.
 *
 * @param v - The source.
 * @param n - How many items to take.
 * @example
 * ```ts
 * async function* counter() { for (let i = 0; ; i++) yield i; }
 * await AsyncIter.collect(AsyncIter.take(counter(), 3)); // [0, 1, 2], and the source is closed
 * ```
 * @category combinators
 */
export async function* take<T>(v: Source<T>, n: number): AsyncGenerator<T, void, undefined> {
  if (!(n > 0)) return;
  let seen = 0;
  for await (const x of v) {
    yield x;
    if (++seen >= n) return;
  }
}

/**
 * Skip the first `n` items, then yield the rest.
 *
 * @param v - The source.
 * @param n - How many items to skip.
 * @example
 * ```ts
 * await AsyncIter.collect(AsyncIter.drop([1, 2, 3, 4], 2)); // [3, 4]
 * ```
 * @category combinators
 */
export async function* drop<T>(v: Source<T>, n: number): AsyncGenerator<T, void, undefined> {
  let seen = 0;
  for await (const x of v) if (seen++ >= n) yield x;
}

/**
 * Map each item to a source and yield its items in turn.
 *
 * @param v - The source.
 * @param f - Returns a sync or async iterable for each item.
 * @example
 * ```ts
 * await AsyncIter.collect(AsyncIter.flatMap(["a b", "c"], s => s.split(" "))); // ["a", "b", "c"]
 * ```
 * @category combinators
 */
export async function* flatMap<T, U>(
  v: Source<T>,
  f: (t: T, index: number) => Source<U>,
): AsyncGenerator<U, void, undefined> {
  let i = 0;
  for await (const x of v) yield* guard("AsyncIter.flatMap callback", () => f(x, i++));
}

/**
 * Running accumulation: yields the accumulator after each item (a `reduce` that shows its steps).
 *
 * @param v - The source.
 * @param init - The starting accumulator (not yielded).
 * @param f - Combines the accumulator and the next item; may be async.
 * @example
 * ```ts
 * await AsyncIter.collect(AsyncIter.scan([1, 2, 3], 0, (a, n) => a + n)); // [1, 3, 6]
 * ```
 * @category combinators
 */
export async function* scan<T, A>(
  v: Source<T>,
  init: A,
  f: (acc: A, t: T) => A | Promise<A>,
): AsyncGenerator<A, void, undefined> {
  let acc = init;
  for await (const x of v) yield (acc = await guardAsync("AsyncIter.scan callback", () => f(acc, x)));
}

/**
 * Group items into arrays of `n`; the last group may be shorter.
 *
 * @param v - The source.
 * @param n - Group size, a positive integer. Invalid sizes return an error before iteration.
 * @example
 * ```ts
 * await AsyncIter.collect(AsyncIter.chunk([1, 2, 3, 4, 5], 2).getOrThrow()); // [[1, 2], [3, 4], [5]]
 * ```
 * @category combinators
 */
export function chunk<T>(v: Source<T>, n: number) {
  const checked = chunkSize(n);
  return checked.ok ? Result.ok(batches(v, checked.value)) : checked;
}

/**
 * Batch plain values. Alias of {@link chunk}.
 *
 * @category combinators
 */
export const chunkValues = chunk;

async function* batches<T>(v: Source<T>, n: number): AsyncGenerator<T[], void, undefined> {
  let buf: T[] = [];
  for await (const x of v) {
    buf.push(x);
    if (buf.length === n) {
      yield buf;
      buf = [];
    }
  }
  if (buf.length > 0) yield buf;
}

/**
 * Each source in turn: the next is opened only when the previous is exhausted.
 *
 * @param sources - The sources, in order.
 * @example
 * ```ts
 * await AsyncIter.collect(AsyncIter.concat([1, 2], [3])); // [1, 2, 3]
 * ```
 * @category combinators
 */
export async function* concat<T>(...sources: Source<T>[]): AsyncGenerator<T, void, undefined> {
  for (const s of sources) yield* s;
}

/**
 * Interleave sources in the order items arrive. Each source has at most one read in flight, so
 * memory is bounded by the number of sources. An error from any source ends the merge, and the
 * others are closed.
 *
 * @param sources - The sources to read concurrently.
 * @example
 * ```ts
 * async function* ticks(label: string, ms: number) {
 *   for (let i = 0; i < 2; i++) yield await new Promise<string>(done => setTimeout(done, ms, label + i));
 * }
 * for await (const tick of AsyncIter.merge(ticks("slow", 20), ticks("fast", 5))) console.log(tick); // fast0, fast1, slow0, slow1
 * ```
 * @category combinators
 */
export async function* merge<T>(...sources: Source<T>[]): AsyncGenerator<T, void, undefined> {
  const its = sources.map(open);
  const pending = new Map<number, Promise<{ i: number; r: IteratorResult<T> }>>();
  const pull = (i: number) => pending.set(i, its[i]!.next().then((r) => ({ i, r })));
  its.forEach((_, i) => pull(i));
  try {
    while (pending.size > 0) {
      const { i, r } = await Promise.race(pending.values());
      if (r.done) {
        pending.delete(i);
      } else {
        yield r.value;
        pull(i);
      }
    }
  } finally {
    await Promise.allSettled([...pending.keys()].map((i) => its[i]!.return?.()));
  }
}

/**
 * Read the whole source into an array.
 *
 * @param v - The source.
 * @example
 * ```ts
 * function first100<T>(stream: AsyncIterable<T>) {
 *   return AsyncIter.collect(AsyncIter.take(stream, 100)); // Promise<T[]>
 * }
 * ```
 * @category consumption
 */
export const collect = async <T>(v: Source<T>): Promise<T[]> => {
  const out: T[] = [];
  for await (const x of v) out.push(x);
  return out;
};

/**
 * Fold the whole source into one value.
 *
 * @param v - The source.
 * @param init - The starting accumulator.
 * @param f - Combines the accumulator and the next item; may be async.
 * @example
 * ```ts
 * await AsyncIter.reduce([1, 2, 3], 0, (sum, n) => sum + n); // 6
 * ```
 * @category consumption
 */
export const reduce = async <T, A>(
  v: Source<T>,
  init: A,
  f: (acc: A, t: T) => A | Promise<A>,
): Promise<A> => {
  let acc = init;
  for await (const x of v) acc = await guardAsync("AsyncIter.reduce callback", () => f(acc, x));
  return acc;
};

// -- Result-aware ----------------------------------------------------------

/**
 * Lift plain items into an infallible stream of `Ok`, to feed the Result-aware functions.
 *
 * @param v - The source.
 * @example
 * ```ts
 * await AsyncIter.collectResult(AsyncIter.ok([1, 2])); // Ok([1, 2])
 * ```
 * @category construction
 */
export async function* ok<T>(v: Source<T>): AsyncGenerator<Result<T, never>, void, undefined> {
  for await (const x of v) yield Result.ok(x) as Result<T, never>;
}

/**
 * Collect every `Ok` into an array, or return the first `Err` and close the source.
 *
 * @param v - A fallible stream.
 * @returns `Ok` with all values, or the first `Err`.
 * @example
 * ```ts
 * function readLines(chunks: AsyncIterable<Uint8Array>) {
 *   return AsyncIter.collectResult(TextStream.lines(TextStream.decode(chunks))); // Ok(lines) or the first DecodeError
 * }
 * ```
 * @category consumption
 */
export function collectResult<T, E>(v: Source<Result<T, E>>): AsyncResult<T[], E> {
  return new AsyncResult((resolve, reject) => collectUntilError(v).then(resolve, reject));
}

const collectUntilError = async <T, E>(v: Source<Result<T, E>>): Promise<Result<T[], E>> => {
  const out: T[] = [];
  for await (const r of v) {
    if (!r.ok) return r;
    out.push(r.value);
  }
  return Result.ok(out);
};

/**
 * Split into `[oks, errors]` in input order, draining the whole source: an `Err` does not stop
 * it. For streams whose errors are per item, not terminal.
 *
 * @param v - A stream of Results.
 * @example
 * ```ts
 * const [values, errors] = await AsyncIter.partitionResult(["1", "x", "3"].map(Num.parseInteger));
 * // values: [1, 3], errors: one ParseError. Every row is read; failures do not stop the stream.
 * ```
 * @category consumption
 */
export const partitionResult = async <T, E>(v: Source<Result<T, E>>): Promise<[T[], E[]]> => {
  const oks: T[] = [];
  const errors: E[] = [];
  for await (const r of v) {
    if (!r.ok) errors.push(r.error);
    else oks.push(r.value);
  }
  return [oks, errors];
};

/**
 * Transform each `Ok`; the callback may be async. The first `Err` is passed through and ends the stream.
 *
 * @param v - A fallible stream.
 * @param f - Maps a success value.
 * @example
 * ```ts
 * const doubled = AsyncIter.mapOk(AsyncIter.ok([1, 2]), async n => n * 2);
 * await AsyncIter.collectResult(doubled); // Ok([2, 4])
 * ```
 * @category combinators
 */
export async function* mapOk<T, U, E>(
  v: Source<Result<T, E>>,
  f: (t: T) => U | Promise<U>,
): AsyncGenerator<Result<U, E>, void, undefined> {
  for await (const r of v) {
    if (!r.ok) return yield r;
    yield Result.ok(await guardAsync("AsyncIter.mapOk callback", () => f(r.value))) as Result<U, E>;
  }
}

/**
 * Transform the error of the `Err` that ends the stream; successes pass through untouched.
 *
 * @param v - A fallible stream.
 * @param f - Maps the error.
 * @example
 * ```ts
 * function decodeUpload(chunks: AsyncIterable<Uint8Array>) {
 *   return AsyncIter.mapError(TextStream.decode(chunks), e => new Error("bad upload", { cause: e }));
 * }
 * ```
 * @category combinators
 */
export async function* mapError<T, E, E2>(
  v: Source<Result<T, E>>,
  f: (e: E) => E2,
): AsyncGenerator<Result<T, E2>, void, undefined> {
  for await (const r of v) {
    if (!r.ok) return yield Result.error(guard("AsyncIter.mapError callback", () => f(r.error))) as Result<T, E2>;
    yield r;
  }
}

/**
 * Chain an async fallible step onto each `Ok`. The first `Err`, from the source or from `f`,
 * ends the stream.
 *
 * @param v - A fallible stream.
 * @param f - Returns a `Result` (or a promise of one) for each success value.
 * @example
 * ```ts
 * function parseCounts(chunks: AsyncIterable<Uint8Array>) {
 *   const parsed = AsyncIter.andThen(TextStream.lines(TextStream.decode(chunks)), Num.parseInteger);
 *   return AsyncIter.collectResult(parsed); // Ok(numbers) or the first line that is not an integer
 * }
 * ```
 * @category combinators
 */
export async function* andThen<T, U, E, E2>(
  v: Source<Result<T, E>>,
  f: (t: T) => Result<U, E2> | Promise<Result<U, E2>>,
): AsyncGenerator<Result<U, E | E2>, void, undefined> {
  for await (const r of v) {
    if (!r.ok) return yield r;
    const next = await guardAsync("AsyncIter.andThen callback", () => f(r.value));
    yield next;
    if (!next.ok) return;
  }
}

/**
 * Yield the first item for each key and skip later items with the same key. Remembers one key per distinct value, so memory grows with the number of distinct keys.
 *
 * @example
 * ```ts
 * await AsyncIter.collect(AsyncIter.uniqueBy([{ id: 1 }, { id: 2 }, { id: 1 }], x => x.id)); // [{ id: 1 }, { id: 2 }]
 * ```
 * @category combinators
 */
export async function* uniqueBy<T, K>(
  v: Source<T>, key: (item: T, index: number) => K | Promise<K>,
): AsyncGenerator<T> {
  const seen = new Set<K>();
  let i = 0;
  for await (const item of v) {
    const k = await guardAsync("AsyncIter.uniqueBy", () => key(item, i++));
    if (seen.has(k)) continue;
    seen.add(k);
    yield item;
  }
}

/**
 * Pair items from two sources until either ends. The left source is read first, so it can be read one item further than the right.
 *
 * @example
 * ```ts
 * await AsyncIter.collect(AsyncIter.zipWith([1, 2, 3], ["a", "b"], (n, s) => s + n)); // ["a1", "b2"]
 * ```
 * @category combinators
 */
export async function* zipWith<T, U, R>(
  v: Source<T>, other: Source<U>, f: (a: T, b: U, index: number) => R | Promise<R>,
): AsyncGenerator<R> {
  const right = open(other);
  let done = false;
  let i = 0;
  try {
    for await (const a of v) {
      const b = await right.next();
      if (b.done) {
        done = true;
        return;
      }
      yield await guardAsync("AsyncIter.zipWith", () => f(a, b.value, i++));
    }
  } finally {
    if (!done) await right.return?.();
  }
}
