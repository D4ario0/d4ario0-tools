/**
 * Offer and take items in first-in, first-out order, individually or in batches.
 * Producers and consumers share the same mutable queue.
 *
 * Capacity is checked when the queue is created, so `bounded`, `dropping` and `sliding`
 * return a `Result`. `unbounded` always succeeds. A full `bounded` queue makes producers wait. Choose `dropping` to reject new
 * items, `sliding` to replace the oldest item, or `unbounded` to buffer without a limit.
 *
 * Start a consumer before awaiting an offer that could exceed the
 * available space. Otherwise the producer can wait forever for space. After buffered items and
 * pending offers drain, reads return `Done` for {@link end}, the supplied error
 * for {@link fail}, or `Interrupted` for {@link interrupt}. Use {@link shutdown}
 * to discard buffered work instead.
 *
 * @example
 * ```ts
 * import { Queue } from "@d4ario0/stdx";
 *
 * const jobs = Queue.bounded<string>(1);
 * if (jobs.ok) {
 *   const batch = Queue.collect(jobs.value);
 *   await Queue.offerAll(jobs.value, ["build", "test"]);
 *   Queue.end(jobs.value);
 *   const items = await batch;
 *   if (items.ok) console.log(items.value); // ["build", "test"]
 * }
 * ```
 * @module
 */
import * as Num from "../Num.ts";
import * as Deferred from "./Deferred.ts";
import { Result } from "../Result.ts";
import { TaggedError } from "../Data/TaggedErrors.ts";
import { guard } from "../_internal/guard.ts";

/**
 * Normal end of input.
 * @category errors
 */
export class Done extends /* @__PURE__ */ TaggedError("Queue.Done")<{}> {}
/**
 * A queue capacity was not a non-negative safe integer or `Infinity`.
 * @category errors
 */
export class InvalidCapacity extends /* @__PURE__ */ TaggedError("Queue.InvalidCapacity")<{ capacity: number }> {}
/**
 * A batch size was not a pair of non-negative safe integers with `min <= max`.
 * `max` may be `Infinity`.
 * @category errors
 */
export class InvalidBatch extends /* @__PURE__ */ TaggedError("Queue.InvalidBatch")<{ min: number; max: number }> {}
/**
 * The queue was interrupted or shut down.
 * @category errors
 */
export class Interrupted extends /* @__PURE__ */ TaggedError("Queue.Interrupted")<{}> {}

type Strategy = "suspend" | "dropping" | "sliding";
interface Options {
  readonly capacity?: number;
  readonly strategy?: Strategy;
}
const write = /* @__PURE__ */ Symbol("enqueue");
const read = /* @__PURE__ */ Symbol("dequeue");
/**
 * Producer view of a queue.
 * @category types
 */
export interface Enqueue<A, E = never> extends Required<Options> {
  readonly [write]: (value: A, error: E) => void;
}
/**
 * Consumer view of a queue.
 * @category types
 */
export interface Dequeue<A, E = never> extends Required<Options> {
  readonly [read]: () => [A, E];
}
/**
 * A queue with both producer and consumer capabilities.
 * @category types
 */
export interface Queue<A, E = never> extends Enqueue<A, E>, Dequeue<A, E> {}

type Batch<A, E> = Result<A[], E | Done | Interrupted>;
type Reader<A, E> = {
  min: number;
  max: number;
  peek: boolean;
  ready: Deferred.Deferred<A[], E | Done | Interrupted>;
};
type Writer<A> = { items: A[]; offset: number; resolve: (remaining: A[]) => void };

class State<A, E> implements Queue<A, E> {
  declare readonly [write]: (value: A, error: E) => void;
  declare readonly [read]: () => [A, E];
  readonly capacity: number;
  readonly strategy: Strategy;
  buffer: A[] = [];
  head = 0;
  readers = new Set<Reader<A, E>>();
  writers = new Set<Writer<A>>();
  closing?: { error: E | Done | Interrupted };
  readonly completion = Deferred.make<void, E | Interrupted>();

  constructor({ capacity = Infinity, strategy = "suspend" }: Options) {
    this.capacity = capacity;
    this.strategy = strategy;
  }

  get length() { return this.buffer.length - this.head; }
  get finished() { return this.closing && !this.length && !this.writers.size; }

  remove(n: number) {
    const items = this.buffer.slice(this.head, this.head + n);
    // Release references even when producers keep a large buffer full.
    (this.buffer as (A | undefined)[]).fill(undefined, this.head, this.head + items.length);
    this.head += items.length;
    // Compact geometrically to avoid shifting the entire backlog on each take.
    if (this.head * 2 >= this.buffer.length) {
      this.buffer = this.buffer.slice(this.head);
      this.head = 0;
    }
    return items;
  }

  // A zero-capacity queue transfers directly from the oldest suspended writer.
  receive(min: number, max: number, peek = false): Batch<A, E> | undefined {
    if (this.closing && this.finished) return Result.error(this.closing.error) as Batch<A, E>;
    if (!min || !max) return Result.ok([]);
    if (!this.capacity && this.writers.size) {
      const writer = this.writers.values().next().value!;
      const item = writer.items[writer.offset] as A;
      if (!peek && ++writer.offset === writer.items.length) {
        this.writers.delete(writer);
        writer.resolve([]);
      }
      return Result.ok([item]);
    }
    if (!this.length || (!this.closing && this.length < Math.min(min, this.capacity))) return;
    return Result.ok(peek ? [this.buffer[this.head] as A] : this.remove(max));
  }

  // Refill after each read. Skip readers whose minimum is not yet satisfied.
  flush() {
    while (true) {
      for (const writer of this.writers) {
        while (this.length < this.capacity && writer.offset < writer.items.length) {
          this.buffer.push((writer.items[writer.offset++])!);
        }
        if (writer.offset < writer.items.length) break;
        this.writers.delete(writer);
        writer.resolve([]);
      }
      let consumed = false;
      for (const reader of this.readers) {
        const result = this.receive(reader.min, reader.max, reader.peek);
        if (!result) continue;
        this.readers.delete(reader);
        Deferred.complete(reader.ready, result);
        if (!reader.peek && result.ok) {
          consumed = true;
          break;
        }
      }
      if (!consumed) break;
    }
    if (this.closing && this.finished) {
      const { error } = this.closing;
      if (error instanceof Done) Deferred.succeed(this.completion, undefined);
      else Deferred.fail(this.completion, error);
    }
  }

  send(items: A[], wait: false): A[];
  send(items: A[], wait: true): A[] | Promise<A[]>;
  send(items: A[], wait: boolean): A[] | Promise<A[]> {
    if (this.closing || !items.length) return items;
    if (wait && this.strategy === "suspend") {
      return new Promise(resolve => {
        this.writers.add({ items, offset: 0, resolve });
        this.flush();
      });
    }
    for (const [i, item] of items.entries()) {
      if (this.length >= this.capacity) {
        if (!this.capacity && this.readers.size) {
          // A peek alone cannot accept a rendezvous.
          if ([...this.readers].some(r => !r.peek)) {
            this.buffer.push(item);
            this.flush();
            continue;
          }
        }
        if (this.strategy !== "sliding") return items.slice(i);
        if (!this.capacity) continue;
        this.remove(1);
      }
      this.buffer.push(item);
      if (this.readers.size) this.flush();
    }
    return [];
  }

  wait(min: number, max: number, peek = false): Promise<Batch<A, E>> {
    const ready = Deferred.make<A[], E | Done | Interrupted>();
    this.readers.add({ min, max, peek, ready });
    this.flush();
    return Deferred.await(ready);
  }

  close(error: E | Done | Interrupted) {
    if (this.closing) return false;
    this.closing = { error };
    this.flush();
    return true;
  }
}

// Both views refer to the same private implementation.
const state = <A, E>(v: Enqueue<A, E> | Dequeue<A, E>) => v as State<A, E>;

/**
 * Test whether a value is a queue.
 * @category inspection
 */
export const isQueue = <A = unknown, E = unknown>(v: unknown): v is Queue<A, E> => v instanceof State;
/**
 * Test for a producer view.
 * @category inspection
 */
export const isEnqueue = <A = unknown, E = unknown>(v: unknown): v is Enqueue<A, E> => v instanceof State;
/**
 * Test for a consumer view.
 * @category inspection
 */
export const isDequeue = <A = unknown, E = unknown>(v: unknown): v is Dequeue<A, E> => v instanceof State;
/**
 * Restrict access to producer operations.
 * @category conversion
 */
export const asEnqueue = <A, E>(v: Queue<A, E>): Enqueue<A, E> => v;
/**
 * Restrict access to consumer operations.
 * @category conversion
 */
export const asDequeue = <A, E>(v: Queue<A, E>): Dequeue<A, E> => v;

/**
 * Create a queue with optional `capacity` (default `Infinity`) and `strategy`
 * (default `"suspend"`, also accepts `"dropping"` or `"sliding"`). The second type
 * parameter is the error that producers can pass to {@link fail}.
 *
 * @returns The queue, or `InvalidCapacity` if capacity is neither a non-negative safe integer nor `Infinity`.
 * @category construction
 */
export function make<A, E = never>(options: Options = {}): Result<Queue<A, E>, InvalidCapacity> {
  const { capacity = Infinity } = options;
  return capacity === Infinity || (Num.isSafeInteger(capacity) && capacity >= 0)
    ? Result.ok(new State<A, E>(options))
    : Result.error(new InvalidCapacity({ capacity }));
}
/**
 * Wait for space when full. With zero capacity, each offer waits for a consumer to take the item.
 *
 * @returns The queue, or `InvalidCapacity` if capacity is neither a non-negative safe integer nor `Infinity`.
 * @category construction
 */
export const bounded = <A, E = never>(capacity: number) => make<A, E>({ capacity });
/**
 * Discard new arrivals when full.
 *
 * @returns The queue, or `InvalidCapacity` if capacity is neither a non-negative safe integer nor `Infinity`.
 * @category construction
 */
export const dropping = <A, E = never>(capacity: number) => make<A, E>({ capacity, strategy: "dropping" });
/**
 * Evict the oldest element when full.
 *
 * @returns The queue, or `InvalidCapacity` if capacity is neither a non-negative safe integer nor `Infinity`.
 * @category construction
 */
export const sliding = <A, E = never>(capacity: number) => make<A, E>({ capacity, strategy: "sliding" });
/**
 * Buffer any number of elements.
 * @category construction
 */
export const unbounded = <A, E = never>(): Queue<A, E> => new State<A, E>({});

/**
 * Resolve to `true` on acceptance or `false` if the queue is closed or drops the offer. A full bounded queue waits for space.
 * @category offering
 */
export async function offer<A, E>(v: Enqueue<A, E>, item: NoInfer<A>) {
  return (await state(v).send([item], true)).length === 0;
}
/**
 * Return `false` immediately if the item cannot be accepted. A sliding queue still evicts the oldest item.
 * @category offering
 */
export function offerUnsafe<A, E>(v: Enqueue<A, E>, item: NoInfer<A>) {
  return offerAllUnsafe(v, [item]).length === 0;
}
/**
 * Offer a finite iterable in order. Resolve to an empty array if all items
 * were accepted, or the remaining items in their original order. If iteration
 * throws, the promise rejects with a `Panic` before any items are offered.
 *
 * @example
 * ```ts
 * import { Queue } from "@d4ario0/stdx";
 *
 * const jobs = Queue.dropping<number>(2).getOrThrow();
 * await Queue.offerAll(jobs, [1, 2, 3]); // [3]
 * Queue.clear(jobs).getOrThrow(); // [1, 2]
 * ```
 * @category offering
 */
export async function offerAll<A, E>(v: Enqueue<A, E>, items: Iterable<NoInfer<A>>) {
  return state(v).send(guard("Queue.offerAll", () => Array.from(items)), true);
}
/**
 * Return the suffix that could not be accepted immediately.
 * @throws `Panic` if iterating the input throws.
 * @category offering
 */
export function offerAllUnsafe<A, E>(v: Enqueue<A, E>, items: Iterable<NoInfer<A>>) {
  return state(v).send(guard("Queue.offerAllUnsafe", () => Array.from(items)), false);
}

/**
 * Reject new offers and let consumers drain buffered items and pending offers.
 * Subsequent reads return a failed result with `Done`. Return `false` if already closing.
 * @category completion
 */
export const end = <A, E>(v: Enqueue<A, E>) => state(v).close(new Done());
/**
 * Synchronous alias for end.
 * @category completion
 */
export const endUnsafe = end;
/**
 * Deliver an error after outstanding offers drain.
 * @category completion
 */
export const fail = <A, E>(v: Enqueue<A, E>, error: NoInfer<E>) => state(v).close(error);
/**
 * Modus uses the error itself as the failure cause.
 * @category completion
 */
export const failCause = fail;
/**
 * Synchronous alias for fail.
 * @category completion
 */
export const failCauseUnsafe = fail;
/**
 * Close with `Interrupted` after buffered items and pending offers drain. Use `shutdown` to discard work immediately.
 * @category completion
 */
export const interrupt = <A, E>(v: Enqueue<A, E>) => state(v).close(new Interrupted());
/**
 * Discard buffered items immediately and return unsent items to waiting producers.
 * Readers receive `Interrupted` unless the queue already has a terminal outcome.
 * @category completion
 */
export function shutdown<A, E>(v: Enqueue<A, E>) {
  const q = state(v);
  if (q.finished) return false;
  q.closing ??= { error: new Interrupted() };
  q.buffer = [];
  q.head = 0;
  for (const writer of q.writers) writer.resolve(writer.items.slice(writer.offset));
  q.writers.clear();
  q.flush();
  return true;
}
/**
 * Synchronous alias for shutdown.
 * @category completion
 */
export const shutdownUnsafe = shutdown;

/**
 * Wait for at least `min` items and take up to `max`. Capacity limits the minimum,
 * and closing allows a shorter batch. A zero-capacity queue transfers one item
 * at a time. A minimum of zero returns an empty batch while the queue is open.
 *
 * @returns The batch, or `InvalidBatch` unless `min` and `max` are non-negative safe integers
 *   with `min <= max`. `max` may also be `Infinity`.
 * @category consumption
 */
export async function takeBetween<A, E>(
  v: Dequeue<A, E>, min: number, max: number,
): Promise<Result<A[], E | Done | Interrupted | InvalidBatch>> {
  if (!Num.isSafeInteger(min) || min < 0 || max < min || (max !== Infinity && !Num.isSafeInteger(max))) {
    return Result.error(new InvalidBatch({ min, max })) as Result<A[], E | Done | Interrupted | InvalidBatch>;
  }
  return state(v).wait(min, max);
}
/**
 * Wait for `n` items. Capacity or completion can shorten the batch.
 *
 * @returns The batch, or `InvalidBatch` if `n` is not a non-negative safe integer.
 * @category consumption
 */
export const takeN = <A, E>(v: Dequeue<A, E>, n: number) => takeBetween(v, n, n);
/**
 * Wait for an item and take all currently buffered items.
 * @category consumption
 */
export const takeAll = <A, E>(v: Dequeue<A, E>) =>
  state(v).wait(1, Infinity) as Promise<Result<[A, ...A[]], E | Done | Interrupted>>;
const first = <A, E>(batch: Batch<A, E>) =>
  (batch.ok ? Result.ok(batch.value[0]!) : batch) as Result<A, E | Done | Interrupted>;
/**
 * Wait for and remove the oldest item.
 * @category consumption
 */
export const take = async <A, E>(v: Dequeue<A, E>) => first(await state(v).wait(1, 1));
/**
 * Wait for the oldest item without removing it.
 * @category inspection
 */
export const peek = async <A, E>(v: Dequeue<A, E>) => first(await state(v).wait(1, 1, true));
/**
 * Return `undefined` if a read would block. Otherwise return the oldest item
 * or a failure with `Done`, `Interrupted` or the producer's error.
 * @category consumption
 */
export function takeUnsafe<A, E>(v: Dequeue<A, E>) {
  const q = state(v);
  const result = q.receive(1, 1);
  q.flush();
  return result && first(result);
}
/**
 * Remove one item immediately. Use `takeUnsafe` to distinguish an empty queue, a terminal error and a queued `undefined`.
 * @category consumption
 */
export const poll = <A, E>(v: Dequeue<A, E>) => takeUnsafe(v)?.getOrDefault(undefined);
/**
 * Drain the current buffer without waiting. A normally completed queue returns
 * an empty array; a failed or interrupted queue returns the terminal error once drained.
 * @category consumption
 */
export function clear<A, E>(v: Dequeue<A, E>): Result<A[], E | Interrupted> {
  const q = state(v);
  if (q.closing && q.finished && !(q.closing.error instanceof Done)) return Result.error(q.closing.error) as Result<A[], E | Interrupted>;
  const items = q.remove(q.length);
  q.flush();
  return Result.ok(items);
}
/**
 * Accumulate items until `end` and return them in order. Failure or interruption
 * returns an `Err` without the accumulated items. Use `take` for long-lived queues.
 * @category consumption
 */
export async function collect<A, E>(v: Dequeue<A, E>): Promise<Result<A[], E | Interrupted>> {
  const items: A[] = [];
  while (true) {
    const batch = await takeAll(v);
    if (!batch.ok) return batch.error instanceof Done ? Result.ok(items) : Result.error(batch.error as E | Interrupted) as Result<A[], E | Interrupted>;
    for (const item of batch.value) items.push(item);
  }
}
/**
 * Resume eligible readers. Offers already do this automatically.
 * @category offering
 */
export const flush = <A, E>(v: Enqueue<A, E>) => state(v).flush();
/**
 * Synchronous alias for flush.
 * @category offering
 */
export const flushUnsafe = flush;
const awaitCompletion = <A, E>(v: Dequeue<A, E>) => Deferred.await(state(v).completion);
/**
 * Wait for closure and draining without consuming items. Resolves to `Ok(undefined)`
 * after normal completion or `Err` on failure or interruption. Consumers may
 * still be processing items they have already taken.
 * @category completion
 */
export { awaitCompletion as await };
/**
 * Count buffered items, excluding suspended writers.
 * @category inspection
 */
export const size = <A, E>(v: Dequeue<A, E>) => state(v).length;
/**
 * Synchronous alias for size.
 * @category inspection
 */
export const sizeUnsafe = size;
/**
 * Check whether the buffer is at capacity.
 * @category inspection
 */
export const isFull = <A, E>(v: Dequeue<A, E>) => size(v) === v.capacity;
/**
 * Synchronous alias for isFull.
 * @category inspection
 */
export const isFullUnsafe = isFull;
/**
 * End the queue on a successful Result or fail it with the Result's error.
 * @category completion
 */
export async function into<A, E>(result: Result<unknown, NoInfer<E>> | Promise<Result<unknown, NoInfer<E>>>, v: Enqueue<A, E>) {
  const outcome = await result;
  return outcome.ok ? end(v) : fail(v, outcome.error);
}
