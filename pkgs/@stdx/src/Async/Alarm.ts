/**
 * One pending deadline, delivered to a handler. `Alarm.make(handler)` creates an alarm that runs the handler
 * with the instant it was set for when that time arrives. There is a single slot: `set(at)` replaces whatever
 * was pending, `get()` reads it (or `undefined`) and `delete()` cancels it. Success from `set` confirms the
 * deadline was scheduled, not that it fired.
 *
 * The alarm clears its slot before delivery, so the handler can set the next occurrence itself, which is how
 * `Cron` plus `Alarm` runs recurring work. A handler that throws is recorded in `lastError()` and passed to
 * the optional `onError`. On a host that owns storage and delivery, such as a Durable Object, adapt its single
 * alarm slot with `fromBackend`; `@d4ario0/stdx` then starts no local timers.
 *
 * @example
 * ```ts
 * import { Alarm } from "@d4ario0/stdx";
 *
 * const alarm = Alarm.make(at => { console.log(at); });
 * await alarm.delete();
 * await alarm.get(); // Ok(undefined)
 * ```
 *
 * @module
 */
import { TaggedError } from "../Data/TaggedErrors.ts";
import * as Clock from "./Clock.ts";
import { AsyncResult, Result } from "../Result.ts";
import { Temporal } from "../Temporal.ts";

type Instant = Temporal.Instant;

/**
 * Custom hosts own storage, delivery and retries. Register the handler with the host.
 *
 * @category types
 */
export interface Backend<E> {
  /** Read the pending deadline, or `undefined` if none is set. */
  get(): Promise<Result<Instant | undefined, E>>;
  /** Replace the pending deadline. Success confirms scheduling, not delivery. */
  set(at: Instant): Promise<Result<void, E>>;
  /** Cancel the pending deadline. */
  delete(): Promise<Result<void, E>>;
}

/**
 * A single pending deadline. Backend failures use the error channel `E`.
 *
 * @category types
 */
export interface Alarm<E = never> {
  /** Read the pending deadline, or `undefined` if none is set. */
  get(): AsyncResult<Instant | undefined, E>;
  /** Replace the pending deadline. Success confirms scheduling, not delivery. */
  set(at: Instant): AsyncResult<void, E>;
  /** Cancel the pending deadline. */
  delete(): AsyncResult<void, E>;
}

/**
 * Adapt a host's single alarm slot without starting any local timers.
 *
 * @category construction
 */
export function fromBackend<E>(backend: Backend<E>): Alarm<E> {
  return {
    get: () => new AsyncResult((resolve, reject) => backend.get().then(resolve, reject)),
    set: (at) => new AsyncResult((resolve, reject) => backend.set(at).then(resolve, reject)),
    delete: () => new AsyncResult((resolve, reject) => backend.delete().then(resolve, reject)),
  };
}

/**
 * A scheduled delivery failed after set() accepted the deadline.
 *
 * @category errors
 */
export class DeliveryError extends /* @__PURE__ */ TaggedError("Alarm.DeliveryError")<{
  at: Instant;
  phase: "wait" | "handler";
  cause: unknown;
}> {}

/**
 * Settings for an in-process alarm.
 *
 * @category configuration
 */
export interface LocalOptions {
  /** Defaults to `Clock.system`. */
  readonly clock?: Clock.Clock;
  /** Called with the cause of each delivery failure. */
  readonly onError?: (cause: unknown) => void;
}

/**
 * An in-process alarm with a record of the latest delivery failure. The slot is cleared before
 * delivery so the handler can reschedule. Its members are bound, so they can be passed around on
 * their own.
 *
 * @example
 * ```ts
 * import { LocalAlarm } from "@d4ario0/stdx/alarm";
 *
 * const alarm = new LocalAlarm(at => { console.log(at); });
 * await alarm.get(); // Ok(undefined)
 * ```
 *
 * @category types
 */
export class LocalAlarm implements Alarm {
  readonly #handler: (at: Instant) => void | Promise<void>;
  readonly #clock: Clock.Clock;
  readonly #onError?: (cause: unknown) => void;
  #failure?: DeliveryError;
  #pending?: Instant;
  #controller?: AbortController;

  constructor(handler: (at: Instant) => void | Promise<void>, options: LocalOptions = {}) {
    this.#handler = handler;
    this.#clock = options.clock ?? Clock.system;
    this.#onError = options.onError && (cause => options.onError?.(cause));
  }

  /** Most recent delivery failure, retained until another failure replaces it. */
  readonly lastError = (): DeliveryError | undefined => this.#failure;

  /** Read the pending deadline, or `undefined` if none is set. */
  readonly get = (): AsyncResult<Instant | undefined, never> => AsyncResult.ok(this.#pending);

  /** Replace the pending deadline. Success confirms scheduling, not delivery. */
  readonly set = (at: Instant): AsyncResult<void, never> => {
    this.#cancel();
    this.#pending = at;
    this.#controller = new AbortController();
    void this.#deliver(at, this.#controller.signal);
    return AsyncResult.ok(undefined);
  };

  /** Cancel the pending deadline. */
  readonly delete = (): AsyncResult<void, never> => {
    this.#cancel();
    return AsyncResult.ok(undefined);
  };

  #cancel() {
    this.#controller?.abort();
    this.#controller = undefined;
    this.#pending = undefined;
  }

  #report(at: Instant, phase: "wait" | "handler", cause: unknown) {
    this.#failure = new DeliveryError({ at, phase, cause });
    this.#onError?.(cause);
  }

  async #deliver(at: Instant, signal: AbortSignal) {
    const clock = this.#clock;
    try {
      do {
        const ns = at.epochNanoseconds - clock.now().epochNanoseconds;
        const delay = Math.min(2_147_483_647, Math.max(0, Number(ns) / 1e6));
        const wait = await clock.sleep(delay, signal);
        if (signal.aborted) return;
        if (!wait.ok) {
          this.#cancel();
          this.#report(at, "wait", wait.error);
          return;
        }
      } while (Temporal.Instant.compare(clock.now(), at) < 0);
    } catch (cause) {
      // A cancelled wait can reject after a replacement has been armed.
      if (signal.aborted) return;
      this.#cancel();
      this.#report(at, "wait", cause);
      return;
    }
    this.#cancel();
    const handler = this.#handler;
    try {
      await handler(at);
    } catch (cause) {
      this.#report(at, "handler", cause);
    }
  }
}

/**
 * Create a {@link LocalAlarm}.
 *
 * @returns A local alarm. Wait or handler failures appear in `lastError()` as `DeliveryError`, not in the result of `set()`.
 *
 * @category construction
 */
export const make = (handler: (at: Instant) => void | Promise<void>, options?: LocalOptions): LocalAlarm =>
  new LocalAlarm(handler, options);
