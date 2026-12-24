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
 *   const batch = jobs.value.collect();
 *   await jobs.value.offerAll(["build", "test"]);
 *   jobs.value.end();
 *   const items = await batch;
 *   if (items.ok) console.log(items.value); // ["build", "test"]
 * }
 * ```
 * @module
 */
import * as Num from "../Num.ts";
import * as Deferred from "./Deferred.ts";
import { type AsyncResult, Result } from "../Result.ts";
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
  /** Resolve to `true` on acceptance or `false` if the queue is closed or drops the offer. A full bounded queue waits for space. */
  offer(item: A): Promise<boolean>;
  /** Return `false` immediately if the item cannot be accepted. A sliding queue still evicts the oldest item. */
  offerUnsafe(item: A): boolean;
  /** Offer a finite iterable in order. Resolve to the items that were not accepted. */
  offerAll<B extends A>(items: Iterable<B>): Promise<B[]>;
  /** Return the suffix that could not be accepted immediately. */
  offerAllUnsafe<B extends A>(items: Iterable<B>): B[];
  /** Reject new offers and let consumers drain what is left. Return `false` if already closing. */
  end(): boolean;
  /** Deliver an error after outstanding offers drain. Return `false` if already closing. */
  fail(error: E): boolean;
  /** Close with `Interrupted` after buffered items and pending offers drain. */
  interrupt(): boolean;
  /** Discard buffered items immediately and return unsent items to waiting producers. */
  shutdown(): boolean;
  /** Resume eligible readers. Offers already do this automatically. */
  flush(): void;
}
/**
 * Consumer view of a queue.
 * @category types
 */
export interface Dequeue<A, E = never> extends Required<Options> {
  readonly [read]: () => [A, E];
  /** Number of buffered items, excluding suspended writers. */
  readonly size: number;
  /** Whether the buffer is at capacity. */
  isFull(): boolean;
  /** Wait for and remove the oldest item. */
  take(): Promise<Result<A, E | Done | Interrupted>>;
  /** Wait for `n` items. Capacity or completion can shorten the batch. */
  takeN(n: number): Promise<Result<A[], E | Done | Interrupted | InvalidBatch>>;
  /** Wait for at least `min` items and take up to `max`. See {@link takeBetween}. */
  takeBetween(min: number, max: number): Promise<Result<A[], E | Done | Interrupted | InvalidBatch>>;
  /** Wait for an item and take all currently buffered items. */
  takeAll(): Promise<Result<[A, ...A[]], E | Done | Interrupted>>;
  /** Take the oldest item now, or return `undefined` if a read would block. */
  takeUnsafe(): Result<A, E | Done | Interrupted> | undefined;
  /** Wait for the oldest item without removing it. */
  peek(): Promise<Result<A, E | Done | Interrupted>>;
  /** Remove one item immediately, or return `undefined`. */
  poll(): A | undefined;
  /** Drain the current buffer without waiting. */
  clear(): Result<A[], E | Interrupted>;
  /** Accumulate items until the queue ends and return them in order. */
  collect(): Promise<Result<A[], E | Interrupted>>;
  /** Wait for closure and draining without consuming items. */
  await(): AsyncResult<void, E | Interrupted>;
}

type Batch<A, E> = Result<A[], E | Done | Interrupted>;
type Reader<A, E> = {
  min: number;
  max: number;
  peek: boolean;
  ready: Deferred.Deferred<A[], E | Done | Interrupted>;
};
type Writer<A> = { items: A[]; offset: number; resolve: (remaining: A[]) => void };

const first = <A, E>(batch: Batch<A, E>) =>
  (batch.ok ? Result.ok(batch.value[0]!) : batch) as Result<A, E | Done | Interrupted>;

/**
 * A queue with both producer and consumer capabilities. Create one with `Queue.bounded`,
 * `Queue.dropping`, `Queue.sliding` or `Queue.unbounded`. The methods and the module functions do
 * the same.
 * @category types
 */
export class Queue<A, E = never> implements Enqueue<A, E>, Dequeue<A, E> {
  declare readonly [write]: (value: A, error: E) => void;
  declare readonly [read]: () => [A, E];
  readonly capacity: number;
  readonly strategy: Strategy;
  #buffer: A[] = [];
  #head = 0;
  readonly #readers = new Set<Reader<A, E>>();
  readonly #writers = new Set<Writer<A>>();
  #closing?: { error: E | Done | Interrupted };
  readonly #completion = new Deferred.Deferred<void, E | Interrupted>();

  private constructor({ capacity = Infinity, strategy = "suspend" }: Options) {
    this.capacity = capacity;
    this.strategy = strategy;
  }

  /** Create a queue from options. See {@link make}. */
  static make<A, E = never>(options: Options = {}): Result<Queue<A, E>, InvalidCapacity> {
    const { capacity = Infinity } = options;
    return capacity === Infinity || (Num.isSafeInteger(capacity) && capacity >= 0)
      ? Result.ok(new Queue<A, E>(options))
      : Result.error(new InvalidCapacity({ capacity }));
  }
  /** Producers wait for space when the queue is full. See {@link bounded}. */
  static bounded<A, E = never>(capacity: number): Result<Queue<A, E>, InvalidCapacity> {
    return Queue.make<A, E>({ capacity });
  }
  /** Discard new arrivals when full. See {@link dropping}. */
  static dropping<A, E = never>(capacity: number): Result<Queue<A, E>, InvalidCapacity> {
    return Queue.make<A, E>({ capacity, strategy: "dropping" });
  }
  /** Evict the oldest element when full. See {@link sliding}. */
  static sliding<A, E = never>(capacity: number): Result<Queue<A, E>, InvalidCapacity> {
    return Queue.make<A, E>({ capacity, strategy: "sliding" });
  }
  /** Buffer any number of elements. See {@link unbounded}. */
  static unbounded<A, E = never>(): Queue<A, E> {
    return new Queue<A, E>({});
  }
  /** End the queue on a successful Result or fail it with the Result's error. See {@link into}. */
  static into<A, E>(result: Result<unknown, NoInfer<E>> | Promise<Result<unknown, NoInfer<E>>>, queue: Enqueue<A, E>): Promise<boolean> {
    return into(result, queue);
  }

  get size(): number { return this.#buffer.length - this.#head; }
  isFull(): boolean { return this.size === this.capacity; }
  /** Restrict access to producer operations. */
  asEnqueue(): Enqueue<A, E> { return this; }
  /** Restrict access to consumer operations. */
  asDequeue(): Dequeue<A, E> { return this; }

  async offer(item: A): Promise<boolean> {
    return (await this.#send([item], true)).length === 0;
  }
  offerUnsafe(item: A): boolean {
    return this.#send([item], false).length === 0;
  }
  async offerAll<B extends A>(items: Iterable<B>): Promise<B[]> {
    return await this.#send(guard("Queue.offerAll", () => Array.from(items)), true) as B[];
  }
  offerAllUnsafe<B extends A>(items: Iterable<B>): B[] {
    return this.#send(guard("Queue.offerAllUnsafe", () => Array.from(items)), false) as B[];
  }

  end(): boolean { return this.#close(new Done()); }
  fail(error: E): boolean { return this.#close(error); }
  interrupt(): boolean { return this.#close(new Interrupted()); }
  shutdown(): boolean {
    if (this.#finished()) return false;
    this.#closing ??= { error: new Interrupted() };
    this.#buffer = [];
    this.#head = 0;
    for (const writer of this.#writers) writer.resolve(writer.items.slice(writer.offset));
    this.#writers.clear();
    this.flush();
    return true;
  }

  async takeBetween(min: number, max: number): Promise<Result<A[], E | Done | Interrupted | InvalidBatch>> {
    if (!Num.isSafeInteger(min) || min < 0 || max < min || (max !== Infinity && !Num.isSafeInteger(max))) {
      return Result.error(new InvalidBatch({ min, max })) as Result<A[], E | Done | Interrupted | InvalidBatch>;
    }
    return this.#wait(min, max);
  }
  takeN(n: number): Promise<Result<A[], E | Done | Interrupted | InvalidBatch>> {
    return this.takeBetween(n, n);
  }
  takeAll(): Promise<Result<[A, ...A[]], E | Done | Interrupted>> {
    return this.#wait(1, Infinity) as Promise<Result<[A, ...A[]], E | Done | Interrupted>>;
  }
  async take(): Promise<Result<A, E | Done | Interrupted>> {
    return first(await this.#wait(1, 1));
  }
  async peek(): Promise<Result<A, E | Done | Interrupted>> {
    return first(await this.#wait(1, 1, true));
  }
  takeUnsafe(): Result<A, E | Done | Interrupted> | undefined {
    const result = this.#receive(1, 1);
    this.flush();
    return result && first(result);
  }
  poll(): A | undefined {
    return this.takeUnsafe()?.getOrDefault(undefined);
  }
  clear(): Result<A[], E | Interrupted> {
    if (this.#closing && this.#finished() && !(this.#closing.error instanceof Done)) {
      return Result.error(this.#closing.error) as Result<A[], E | Interrupted>;
    }
    const items = this.#remove(this.size);
    this.flush();
    return Result.ok(items);
  }
  async collect(): Promise<Result<A[], E | Interrupted>> {
    const items: A[] = [];
    while (true) {
      const batch = await this.takeAll();
      if (!batch.ok) return batch.error instanceof Done ? Result.ok(items) : Result.error(batch.error as E | Interrupted) as Result<A[], E | Interrupted>;
      for (const item of batch.value) items.push(item);
    }
  }
  await(): AsyncResult<void, E | Interrupted> {
    return this.#completion.await();
  }

  // Refill after each read. Skip readers whose minimum is not yet satisfied.
  flush(): void {
    while (true) {
      for (const writer of this.#writers) {
        while (this.size < this.capacity && writer.offset < writer.items.length) {
          this.#buffer.push((writer.items[writer.offset++])!);
        }
        if (writer.offset < writer.items.length) break;
        this.#writers.delete(writer);
        writer.resolve([]);
      }
      let consumed = false;
      for (const reader of this.#readers) {
        const result = this.#receive(reader.min, reader.max, reader.peek);
        if (!result) continue;
        this.#readers.delete(reader);
        reader.ready.complete(result);
        if (!reader.peek && result.ok) {
          consumed = true;
          break;
        }
      }
      if (!consumed) break;
    }
    if (this.#closing && this.#finished()) {
      const { error } = this.#closing;
      if (error instanceof Done) this.#completion.succeed(undefined);
      else this.#completion.fail(error);
    }
  }

  #finished(): boolean {
    return this.#closing !== undefined && !this.size && !this.#writers.size;
  }

  #remove(n: number): A[] {
    const items = this.#buffer.slice(this.#head, this.#head + n);
    // Release references even when producers keep a large buffer full.
    (this.#buffer as (A | undefined)[]).fill(undefined, this.#head, this.#head + items.length);
    this.#head += items.length;
    // Compact geometrically to avoid shifting the entire backlog on each take.
    if (this.#head * 2 >= this.#buffer.length) {
      this.#buffer = this.#buffer.slice(this.#head);
      this.#head = 0;
    }
    return items;
  }

  // A zero-capacity queue transfers directly from the oldest suspended writer.
  #receive(min: number, max: number, peek = false): Batch<A, E> | undefined {
    if (this.#closing && this.#finished()) return Result.error(this.#closing.error) as Batch<A, E>;
    if (!min || !max) return Result.ok([]);
    if (!this.capacity && this.#writers.size) {
      const writer = this.#writers.values().next().value!;
      const item = writer.items[writer.offset] as A;
      if (!peek && ++writer.offset === writer.items.length) {
        this.#writers.delete(writer);
        writer.resolve([]);
      }
      return Result.ok([item]);
    }
    if (!this.size || (!this.#closing && this.size < Math.min(min, this.capacity))) return;
    return Result.ok(peek ? [this.#buffer[this.#head] as A] : this.#remove(max));
  }

  #send(items: A[], wait: false): A[];
  #send(items: A[], wait: true): A[] | Promise<A[]>;
  #send(items: A[], wait: boolean): A[] | Promise<A[]> {
    if (this.#closing || !items.length) return items;
    if (wait && this.strategy === "suspend") {
      return new Promise(resolve => {
        this.#writers.add({ items, offset: 0, resolve });
        this.flush();
      });
    }
    for (const [i, item] of items.entries()) {
      if (this.size >= this.capacity) {
        if (!this.capacity && this.#readers.size) {
          // A peek alone cannot accept a rendezvous.
          if ([...this.#readers].some(r => !r.peek)) {
            this.#buffer.push(item);
            this.flush();
            continue;
          }
        }
        if (this.strategy !== "sliding") return items.slice(i);
        if (!this.capacity) continue;
        this.#remove(1);
      }
      this.#buffer.push(item);
      if (this.#readers.size) this.flush();
    }
    return [];
  }

  #wait(min: number, max: number, peek = false): Promise<Batch<A, E>> {
    const ready = new Deferred.Deferred<A[], E | Done | Interrupted>();
    this.#readers.add({ min, max, peek, ready });
    this.flush();
    return ready.await();
  }

  #close(error: E | Done | Interrupted): boolean {
    if (this.#closing) return false;
    this.#closing = { error };
    this.flush();
    return true;
  }
}

/**
 * Test whether a value is a queue.
 * @category inspection
 */
export const isQueue = <A = unknown, E = unknown>(v: unknown): v is Queue<A, E> => v instanceof Queue;
/**
 * Test for a producer view.
 * @category inspection
 */
export const isEnqueue = <A = unknown, E = unknown>(v: unknown): v is Enqueue<A, E> => v instanceof Queue;
/**
 * Test for a consumer view.
 * @category inspection
 */
export const isDequeue = <A = unknown, E = unknown>(v: unknown): v is Dequeue<A, E> => v instanceof Queue;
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
export const make = <A, E = never>(options: Options = {}): Result<Queue<A, E>, InvalidCapacity> => Queue.make(options);
/**
 * Wait for space when full. With zero capacity, each offer waits for a consumer to take the item.
 *
 * @returns The queue, or `InvalidCapacity` if capacity is neither a non-negative safe integer nor `Infinity`.
 * @category construction
 */
export const bounded = <A, E = never>(capacity: number): Result<Queue<A, E>, InvalidCapacity> => Queue.bounded(capacity);
/**
 * Discard new arrivals when full.
 *
 * @returns The queue, or `InvalidCapacity` if capacity is neither a non-negative safe integer nor `Infinity`.
 * @category construction
 */
export const dropping = <A, E = never>(capacity: number): Result<Queue<A, E>, InvalidCapacity> => Queue.dropping(capacity);
/**
 * Evict the oldest element when full.
 *
 * @returns The queue, or `InvalidCapacity` if capacity is neither a non-negative safe integer nor `Infinity`.
 * @category construction
 */
export const sliding = <A, E = never>(capacity: number): Result<Queue<A, E>, InvalidCapacity> => Queue.sliding(capacity);
/**
 * Buffer any number of elements.
 * @category construction
 */
export const unbounded = <A, E = never>(): Queue<A, E> => Queue.unbounded();

/**
 * Resolve to `true` on acceptance or `false` if the queue is closed or drops the offer. A full bounded queue waits for space.
 * @category offering
 */
export const offer = <A, E>(v: Enqueue<A, E>, item: NoInfer<A>): Promise<boolean> => v.offer(item);
/**
 * Return `false` immediately if the item cannot be accepted. A sliding queue still evicts the oldest item.
 * @category offering
 */
export const offerUnsafe = <A, E>(v: Enqueue<A, E>, item: NoInfer<A>): boolean => v.offerUnsafe(item);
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
 * await jobs.offerAll([1, 2, 3]); // [3]
 * jobs.clear().getOrThrow(); // [1, 2]
 * ```
 * @category offering
 */
export const offerAll = <A, E>(v: Enqueue<A, E>, items: Iterable<NoInfer<A>>): Promise<A[]> => v.offerAll<A>(items);
/**
 * Return the suffix that could not be accepted immediately.
 * @throws `Panic` if iterating the input throws.
 * @category offering
 */
export const offerAllUnsafe = <A, E>(v: Enqueue<A, E>, items: Iterable<NoInfer<A>>): A[] => v.offerAllUnsafe<A>(items);

/**
 * Reject new offers and let consumers drain buffered items and pending offers.
 * Subsequent reads return a failed result with `Done`. Return `false` if already closing.
 * @category completion
 */
export const end = <A, E>(v: Enqueue<A, E>) => v.end();
/**
 * Same as {@link end}.
 * @deprecated Use {@link end}.
 * @category completion
 */
export const endUnsafe = end;
/**
 * Deliver an error after outstanding offers drain.
 * @category completion
 */
export const fail = <A, E>(v: Enqueue<A, E>, error: NoInfer<E>) => v.fail(error);
/**
 * Same as {@link fail}.
 * @deprecated Use {@link fail}.
 * @category completion
 */
export const failCause = fail;
/**
 * Same as {@link fail}.
 * @deprecated Use {@link fail}.
 * @category completion
 */
export const failCauseUnsafe = fail;
/**
 * Close with `Interrupted` after buffered items and pending offers drain. Use `shutdown` to discard work immediately.
 * @category completion
 */
export const interrupt = <A, E>(v: Enqueue<A, E>) => v.interrupt();
/**
 * Discard buffered items immediately and return unsent items to waiting producers.
 * Readers receive `Interrupted` unless the queue already has a terminal outcome.
 * @category completion
 */
export const shutdown = <A, E>(v: Enqueue<A, E>): boolean => v.shutdown();
/**
 * Same as {@link shutdown}.
 * @deprecated Use {@link shutdown}.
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
export const takeBetween = <A, E>(
  v: Dequeue<A, E>, min: number, max: number,
): Promise<Result<A[], E | Done | Interrupted | InvalidBatch>> => v.takeBetween(min, max);
/**
 * Wait for `n` items. Capacity or completion can shorten the batch.
 *
 * @returns The batch, or `InvalidBatch` if `n` is not a non-negative safe integer.
 * @category consumption
 */
export const takeN = <A, E>(v: Dequeue<A, E>, n: number) => v.takeN(n);
/**
 * Wait for an item and take all currently buffered items.
 * @category consumption
 */
export const takeAll = <A, E>(v: Dequeue<A, E>) => v.takeAll();
/**
 * Wait for and remove the oldest item.
 * @category consumption
 */
export const take = <A, E>(v: Dequeue<A, E>) => v.take();
/**
 * Wait for the oldest item without removing it.
 * @category inspection
 */
export const peek = <A, E>(v: Dequeue<A, E>) => v.peek();
/**
 * Return `undefined` if a read would block. Otherwise return the oldest item
 * or a failure with `Done`, `Interrupted` or the producer's error.
 * @category consumption
 */
export const takeUnsafe = <A, E>(v: Dequeue<A, E>) => v.takeUnsafe();
/**
 * Remove one item immediately. Use `takeUnsafe` to distinguish an empty queue, a terminal error and a queued `undefined`.
 * @category consumption
 */
export const poll = <A, E>(v: Dequeue<A, E>) => v.poll();
/**
 * Drain the current buffer without waiting. A normally completed queue returns
 * an empty array; a failed or interrupted queue returns the terminal error once drained.
 * @category consumption
 */
export const clear = <A, E>(v: Dequeue<A, E>): Result<A[], E | Interrupted> => v.clear();
/**
 * Accumulate items until `end` and return them in order. Failure or interruption
 * returns an `Err` without the accumulated items. Use `take` for long-lived queues.
 * @category consumption
 */
export const collect = <A, E>(v: Dequeue<A, E>): Promise<Result<A[], E | Interrupted>> => v.collect();
/**
 * Resume eligible readers. Offers already do this automatically.
 * @category offering
 */
export const flush = <A, E>(v: Enqueue<A, E>) => v.flush();
/**
 * Same as {@link flush}.
 * @deprecated Use {@link flush}.
 * @category offering
 */
export const flushUnsafe = flush;
const awaitCompletion = <A, E>(v: Dequeue<A, E>) => v.await();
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
export const size = <A, E>(v: Dequeue<A, E>) => v.size;
/**
 * Same as {@link size}.
 * @deprecated Use {@link size}.
 * @category inspection
 */
export const sizeUnsafe = size;
/**
 * Check whether the buffer is at capacity.
 * @category inspection
 */
export const isFull = <A, E>(v: Dequeue<A, E>) => v.isFull();
/**
 * Same as {@link isFull}.
 * @deprecated Use {@link isFull}.
 * @category inspection
 */
export const isFullUnsafe = isFull;
/**
 * End the queue on a successful Result or fail it with the Result's error.
 * @category completion
 */
export async function into<A, E>(result: Result<unknown, NoInfer<E>> | Promise<Result<unknown, NoInfer<E>>>, v: Enqueue<A, E>) {
  const outcome = await result;
  return outcome.ok ? v.end() : v.fail(outcome.error);
}
