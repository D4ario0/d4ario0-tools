/**
 * Limit how much work runs at once. A semaphore has a capacity of permits, and each acquisition takes a
 * weight of them (one by default; the weight must be an integer from one to the capacity). Local requests wait in
 * first-in, first-out order.
 *
 * `pool.withPermits(weight, fn)` acquires, runs the callback and releases when it settles, including when it
 * throws: use it unless you need manual control. `acquire` waits and `tryAcquire` does not queue (it returns
 * `Ok(undefined)` under contention). Cancelling a wait is an `Interrupted` error, and a cancel after the grant
 * has no effect. A local `release` works once. Pass a backend to `make` to delegate acquisition and release to your own coordination.
 *
 * @example
 * ```ts
 * import { Semaphore } from "@d4ario0/stdx";
 *
 * const pool = Semaphore.make(2).getOrThrow();
 * await pool.withPermits(1, () => 42); // Ok(42)
 * ```
 *
 * @module
 */
import * as Num from "../Num.ts";
import * as Deferred from "./Deferred.ts";
import { TaggedError } from "../Data/TaggedErrors.ts";
import { AsyncResult, Result } from "../Result.ts";
import { guardAsync } from "../_internal/guard.ts";

/**
 * The caller cancelled the wait before receiving permits.
 *
 * @category errors
 */
export class Interrupted extends /* @__PURE__ */ TaggedError("Semaphore.Interrupted")<{}> {}

/**
 * Local permits can be released synchronously and at most once.
 *
 * @category types
 */
export interface Permit {
  release(): void;
}

/**
 * Capture any backend-specific lease identifier in this method's closure.
 *
 * @category types
 */
export interface Lease<E> {
  release(): Promise<Result<void, E>>;
}

/**
 * One logical semaphore, configured for the capacity supplied to the factory.
 * Reserve permits atomically. Return Ok(undefined) for contention in tryAcquire.
 * Honour cancellation until grant, and make release idempotent. The backend owns
 * fairness, lease renewal, expiry and recovery. Report expected failures as E.
 *
 * @category types
 */
export interface Backend<E> {
  available(): Promise<Result<number, E>>;
  tryAcquire(count: number): Promise<Result<Lease<E> | undefined, E>>;
  acquire(count: number, signal?: AbortSignal): Promise<Result<Lease<E>, E | Interrupted>>;
}

/**
 * Capacity must be a positive safe integer.
 *
 * @category errors
 */
export class InvalidCapacity extends /* @__PURE__ */ TaggedError("Semaphore.InvalidCapacity")<{
  capacity: number;
}> {}
/**
 * The requested number of permits must be an integer from one through capacity.
 *
 * @category errors
 */
export class InvalidWeight extends /* @__PURE__ */ TaggedError("Semaphore.InvalidWeight")<{
  count: number;
  capacity: number;
}> {}

const validCapacity = (capacity: number) => Num.isSafeInteger(capacity) && capacity >= 1;

function validate(count: number, capacity: number) {
  if (!Num.isSafeInteger(count) || count < 1 || count > capacity)
    return new InvalidWeight({ count, capacity });
}

type Waiter = {
  count: number;
  ready: Deferred.Deferred<Permit, Interrupted>;
  signal?: AbortSignal;
  abort?: () => void;
};

/**
 * A local pool of weighted permits with a first-in, first-out queue. Create one with
 * `Semaphore.make`. Allocations and releases are synchronous.
 *
 * @category types
 */
export class Semaphore {
  #free: number;
  readonly #waiters = new Set<Waiter>();

  readonly capacity: number;
  private constructor(capacity: number) {
    this.capacity = capacity;
    this.#free = capacity;
  }

  /** Create a local semaphore, or a {@link BackedSemaphore} when given a backend. See {@link make}. */
  static make(capacity: number): Result<Semaphore, InvalidCapacity>;
  static make<E>(
    capacity: number,
    options: { backend: (capacity: number) => Backend<E> },
  ): Result<BackedSemaphore<E>, InvalidCapacity>;
  static make<E>(capacity: number, options?: { backend: (capacity: number) => Backend<E> }) {
    if (options) return BackedSemaphore.make(capacity, options.backend);
    return validCapacity(capacity) ? Result.ok(new Semaphore(capacity)) : Result.error(new InvalidCapacity({ capacity }));
  }

  /** Snapshot of free permits. A queued request may still have priority. */
  available(): number {
    return this.#free;
  }

  #lease(count: number): Permit {
    this.#free -= count;
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.#free += count;
        this.#flush();
      },
    };
  }

  #flush() {
    for (const waiter of this.#waiters) {
      if (waiter.count > this.#free) break;
      this.#waiters.delete(waiter);
      if (waiter.abort) waiter.signal!.removeEventListener("abort", waiter.abort);
      Deferred.succeed(waiter.ready, this.#lease(waiter.count));
    }
  }

  /** Try once without joining the queue. `Ok(undefined)` means the permits are taken. */
  tryAcquire(count = 1): Result<Permit | undefined, InvalidWeight> {
    const error = validate(count, this.capacity);
    if (error) return Result.error(error);
    return Result.ok(!this.#waiters.size && this.#free >= count ? this.#lease(count) : undefined);
  }

  /** Wait for permits. Cancellation applies only until the request is granted. */
  acquire(count = 1, signal?: AbortSignal): AsyncResult<Permit, Interrupted | InvalidWeight> {
    const error = validate(count, this.capacity);
    if (error) return AsyncResult.error(error);
    if (signal?.aborted) return AsyncResult.error(new Interrupted());
    if (!this.#waiters.size && this.#free >= count) return AsyncResult.ok(this.#lease(count));

    const ready = Deferred.make<Permit, Interrupted>();
    const waiter: Waiter = { count, ready, signal };
    if (signal) {
      waiter.abort = () => {
        if (!this.#waiters.delete(waiter)) return;
        Deferred.fail(ready, new Interrupted());
        this.#flush();
      };
      signal.addEventListener("abort", waiter.abort, { once: true });
    }
    this.#waiters.add(waiter);
    return Deferred.await(ready);
  }

  /** Hold permits until the callback settles, including when it throws. */
  withPermits<A>(count: number, fn: () => A | Promise<A>, signal?: AbortSignal): AsyncResult<A, Interrupted | InvalidWeight> {
    return use<A, never>(this.acquire(count, signal), fn);
  }
}

/**
 * A pool whose backend manages acquisition, release and availability. Create one with
 * `Semaphore.make(capacity, { backend })`.
 *
 * @category types
 */
export class BackedSemaphore<E> {
  readonly capacity: number;
  readonly #backend: Backend<E>;
  private constructor(capacity: number, backend: Backend<E>) {
    this.capacity = capacity;
    this.#backend = backend;
  }

  /** Bind a backend for the given capacity. */
  static make<E>(capacity: number, backend: (capacity: number) => Backend<E>): Result<BackedSemaphore<E>, InvalidCapacity> {
    return validCapacity(capacity) ? Result.ok(new BackedSemaphore(capacity, backend(capacity))) : Result.error(new InvalidCapacity({ capacity }));
  }

  /** Ask the backend for the number of free permits. */
  available(): AsyncResult<number, E> {
    return wrap(this.#backend.available());
  }

  /** Try once without waiting. `Ok(undefined)` means the permits are taken. */
  tryAcquire(count = 1): AsyncResult<Lease<E> | undefined, E | InvalidWeight> {
    const error = validate(count, this.capacity);
    if (error) return AsyncResult.error(error);
    return wrap(this.#backend.tryAcquire(count));
  }

  /** Wait for permits. Cancellation applies only until the request is granted. */
  acquire(count = 1, signal?: AbortSignal): AsyncResult<Lease<E>, E | Interrupted | InvalidWeight> {
    const error = validate(count, this.capacity);
    if (error) return AsyncResult.error(error);
    if (signal?.aborted) return AsyncResult.error(new Interrupted());
    return wrap(this.#backend.acquire(count, signal));
  }

  /** Hold permits until the callback settles, including when it throws. */
  withPermits<A>(count: number, fn: () => A | Promise<A>, signal?: AbortSignal): AsyncResult<A, E | Interrupted | InvalidWeight> {
    return use<A, E>(this.acquire(count, signal), fn);
  }
}

function wrap<A, E>(promise: Promise<Result<A, E>>): AsyncResult<A, E> {
  return new AsyncResult((resolve, reject) => promise.then(resolve, reject));
}

function use<A, E>(
  pending: Promise<Result<Permit | Lease<E>, E | Interrupted | InvalidWeight>>,
  fn: () => A | Promise<A>,
): AsyncResult<A, E | Interrupted | InvalidWeight> {
  async function run() {
    const acquired = await pending;
    if (!acquired.ok) return acquired;
    let value: A;
    let released;
    try {
      value = await guardAsync("Semaphore.withPermits", fn);
    } finally {
      released = await acquired.value.release();
    }
    if (released && !released.ok) return released;
    return Result.ok(value);
  }
  return wrap(run() as Promise<Result<A, E | Interrupted | InvalidWeight>>);
}

/**
 * Create a local semaphore or bind a custom backend once at construction.
 *
 * @returns `InvalidCapacity` unless capacity is a positive safe integer.
 *
 * @category construction
 */
export function make(capacity: number): Result<Semaphore, InvalidCapacity>;
export function make<E>(
  capacity: number,
  options: { backend: (capacity: number) => Backend<E> },
): Result<BackedSemaphore<E>, InvalidCapacity>;
export function make<E>(capacity: number, options?: { backend: (capacity: number) => Backend<E> }) {
  return options ? Semaphore.make(capacity, options) : Semaphore.make(capacity);
}

/**
 * Recognize a local or backend-managed semaphore.
 *
 * @category inspection
 */
export const isSemaphore = (v: unknown): v is Semaphore | BackedSemaphore<unknown> =>
  v instanceof Semaphore || v instanceof BackedSemaphore;

/**
 * Snapshot of free permits. A queued request may still have priority.
 *
 * @category inspection
 */
export function available(s: Semaphore): number;
export function available<E>(s: BackedSemaphore<E>): AsyncResult<number, E>;
export function available<E>(s: Semaphore | BackedSemaphore<E>) {
  return s.available();
}

/**
 * Try once without joining the queue.
 *
 * @returns A permit, `undefined` on contention, `InvalidWeight` for an invalid count or a backend error.
 *
 * @category permits
 */
export function tryAcquire(s: Semaphore, count?: number): Result<Permit | undefined, InvalidWeight>;
export function tryAcquire<E>(
  s: BackedSemaphore<E>,
  count?: number,
): AsyncResult<Lease<E> | undefined, E | InvalidWeight>;
export function tryAcquire<E>(s: Semaphore | BackedSemaphore<E>, count = 1) {
  return s.tryAcquire(count);
}

/**
 * Wait for permits. Cancellation applies only until the request is granted.
 *
 * @returns A permit or lease, `InvalidWeight` for an invalid count, `Interrupted` on cancellation or a backend error.
 *
 * @category permits
 */
export function acquire(
  s: Semaphore,
  count?: number,
  signal?: AbortSignal,
): AsyncResult<Permit, Interrupted | InvalidWeight>;
export function acquire<E>(
  s: BackedSemaphore<E>,
  count?: number,
  signal?: AbortSignal,
): AsyncResult<Lease<E>, E | Interrupted | InvalidWeight>;
export function acquire<E>(s: Semaphore | BackedSemaphore<E>, count = 1, signal?: AbortSignal) {
  return s.acquire(count, signal);
}

/**
 * Return permits acquired manually.
 *
 * @category permits
 */
export function release<E>(permit: Lease<E>): AsyncResult<void, E>;
export function release(permit: Permit): void;
export function release<E>(permit: Permit | Lease<E>) {
  const released = permit.release();
  if (released) return wrap(released);
}

/**
 * Hold permits until the callback settles, including when it throws.
 *
 * @returns The callback value, an acquisition failure or a backend release error. A thrown or rejected callback rejects the promise with `Panic`.
 *
 * @category permits
 */
export function withPermits<A, E = never>(
  s: Semaphore | BackedSemaphore<E>,
  count: number,
  fn: () => A | Promise<A>,
  signal?: AbortSignal,
): AsyncResult<A, E | Interrupted | InvalidWeight> {
  return s.withPermits(count, fn, signal);
}
