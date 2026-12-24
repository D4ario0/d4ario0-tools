/**
 * Time as a value you can swap. A `Clock` reads wall time (`now`) and elapsed time (`monotonic`) and waits
 * (`sleep`), so code that takes a clock can run against the system clock in production and a `Clock.manual()` in
 * tests, where time moves only when you `advance` it and `sleep` waits without a real timer.
 *
 * Delays are non-negative milliseconds or fixed Temporal durations (hours and smaller, no calendar units);
 * anything else is an `InvalidDuration` error, and a cancelled wait is `Interrupted`. Long waits are split to
 * respect the host's 32-bit timer limit, so a delay of days works.
 *
 * @example
 * ```ts
 * import { Clock } from "@d4ario0/stdx";
 *
 * const clock = Clock.manual();
 * const wait = clock.sleep(100);
 * clock.advance(100);
 * await wait; // Ok(undefined), without a real timer
 * ```
 *
 * @module
 */
import * as Deferred from "./Deferred.ts";
import { TaggedError } from "../Data/TaggedErrors.ts";
import * as Num from "../Num.ts";
import { AsyncResult, Result } from "../Result.ts";
import { Temporal } from "../Temporal.ts";

/**
 * Elapsed milliseconds or a fixed duration without calendar units.
 *
 * @category types
 */
export type Delay = number | Temporal.Duration;

/**
 * The delay is negative, non-finite, outside the safe millisecond range or uses calendar units.
 *
 * @category errors
 */
export class InvalidDuration extends /* @__PURE__ */ TaggedError("Clock.InvalidDuration")<{
  message: string;
}> {}

/**
 * The signal cancelled the wait before its deadline.
 *
 * @category errors
 */
export class Interrupted extends /* @__PURE__ */ TaggedError("Clock.Interrupted")<{}> {}

/**
 * Wall and monotonic readings with cancellable waits.
 *
 * @category types
 */
export interface Clock {
  /** Read the current wall-clock instant. */
  now(): Temporal.Instant;
  /** Milliseconds from a clock-specific origin. Only compare readings of the same clock. */
  monotonic(): number;
  /** Wait for a fixed delay, returning `Interrupted` on cancellation or `InvalidDuration` for an invalid delay. */
  sleep(delay: Delay, signal?: AbortSignal): AsyncResult<void, InvalidDuration | Interrupted>;
}

/**
 * An isolated clock that moves only when explicitly advanced.
 *
 * @category types
 */
export interface Manual extends Clock {
  /** Advance both readings atomically, resolving due waits in deadline order. */
  advance(delay: Delay): Result<void, InvalidDuration>;
}

const invalid = (message: string) => Result.error(new InvalidDuration({ message }));
const perMillisecond = 1_000_000n;

const nanos = /* @__PURE__ */ Result.fn(function* nanos(delay: Delay) {
  if (typeof delay === "number") {
    if (!Num.isFinite(delay) || delay < 0 || delay > Number.MAX_SAFE_INTEGER)
      return yield* invalid("Expected non-negative milliseconds within the safe integer range");
    const whole = Math.trunc(delay);
    return BigInt(whole) * perMillisecond + BigInt(Math.round((delay - whole) * 1e6));
  }
  if (delay.sign < 0 || delay.years || delay.months || delay.weeks || delay.days)
    return yield* invalid("Expected a non-negative elapsed duration in hours or smaller units");
  const ns =
    BigInt(delay.hours) * 3_600_000_000_000n +
    BigInt(delay.minutes) * 60_000_000_000n +
    BigInt(delay.seconds) * 1_000_000_000n +
    BigInt(delay.milliseconds) * perMillisecond +
    BigInt(delay.microseconds) * 1000n +
    BigInt(delay.nanoseconds);
  if (ns <= BigInt(Number.MAX_SAFE_INTEGER) * perMillisecond) return ns;
  return yield* invalid("Duration exceeds the safe millisecond range");
});

/**
 * Convert fixed elapsed time to milliseconds, including fractional milliseconds.
 *
 * @returns `InvalidDuration` for negative, non-finite or out-of-range delays or calendar units.
 *
 * @category conversion
 */
export function milliseconds(delay: Delay): Result<number, InvalidDuration> {
  return nanos(delay).map((ns) => Number(ns / perMillisecond) + Number(ns % perMillisecond) / 1e6);
}

type Register = (ns: bigint, wake: () => void) => () => void;

function sleeper(register: Register): Clock["sleep"] {
  return (delay, signal) => {
    const ns = nanos(delay);
    if (!ns.ok) return AsyncResult.error(ns.error);
    if (signal?.aborted) return AsyncResult.error(new Interrupted());
    const ready = Deferred.make<void, Interrupted>();
    const cancel = register(ns.value, () => {
      signal?.removeEventListener("abort", abort);
      Deferred.succeed(ready, undefined);
    });
    function abort() {
      cancel();
      Deferred.fail(ready, new Interrupted());
    }
    if (!Deferred.isDone(ready)) signal?.addEventListener("abort", abort, { once: true });
    return Deferred.await(ready);
  };
}

/**
 * Read system wall time at millisecond resolution.
 *
 * @category inspection
 */
export const now = () => Temporal.Instant.fromEpochMilliseconds(Date.now());
/**
 * Read elapsed milliseconds relative to the host performance clock’s origin.
 *
 * @category inspection
 */
export const monotonic = () => performance.now();

/**
 * Wait for a delay or cancellation. Long waits are split to respect the host's signed 32-bit timer limit.
 *
 * @returns `InvalidDuration` for an invalid delay or `Interrupted` if the signal cancels the wait.
 *
 * @category waiting
 */
export const sleep = /* @__PURE__ */ sleeper((ns, wake) => {
  let remaining = Number((ns + perMillisecond - 1n) / perMillisecond);
  let timer: ReturnType<typeof setTimeout>;
  function arm() {
    const chunk = Math.min(remaining, 2_147_483_647);
    remaining -= chunk;
    timer = setTimeout(remaining > 0 ? arm : wake, chunk);
  }
  arm();
  return () => clearTimeout(timer);
});

/**
 * Use the host wall clock, performance clock and timers together.
 *
 * @category configuration
 */
export const system: Clock = /* @__PURE__ */ Object.freeze({ now, monotonic, sleep });

/**
 * An isolated clock starting at the Unix epoch by default, with no real timers.
 * Its members are bound, so they can be passed around on their own.
 *
 * @example
 * ```ts
 * import { ManualClock } from "@d4ario0/stdx/clock";
 *
 * const clock = new ManualClock();
 * clock.advance(1_500);
 * console.log(clock.monotonic()); // 1500
 * ```
 *
 * @category construction
 */
export class ManualClock implements Manual {
  #instant: Temporal.Instant;
  #elapsed = 0n;
  readonly #pending = new Set<{ deadline: bigint; wake: () => void }>();

  constructor(start: Temporal.Instant = Temporal.Instant.fromEpochMilliseconds(0)) {
    this.#instant = start;
  }

  /** Read the clock's current instant. */
  readonly now = (): Temporal.Instant => this.#instant;

  /** Read the milliseconds advanced since construction. */
  readonly monotonic = (): number => Number(this.#elapsed) / 1e6;

  /** Wait until the clock has been advanced by the delay, or the signal aborts. */
  readonly sleep: Clock["sleep"] = sleeper((ns, wake) => {
    const entry = { deadline: this.#elapsed + ns, wake };
    if (ns === 0n) wake();
    else this.#pending.add(entry);
    return () => this.#pending.delete(entry);
  });

  /** Advance both readings atomically, resolving due waits in deadline order. */
  readonly advance = (delay: Delay): Result<void, InvalidDuration> => {
    const ns = nanos(delay);
    if (!ns.ok) return ns;
    const next = Result.try(
      () => Temporal.Instant.fromEpochNanoseconds(this.#instant.epochNanoseconds + ns.value),
      () => new InvalidDuration({ message: "Advance exceeds the Temporal instant range" }),
    );
    if (!next.ok) return next;
    this.#instant = next.value;
    this.#elapsed += ns.value;
    const due = [...this.#pending]
      .filter((entry) => entry.deadline <= this.#elapsed)
      .sort((a, b) => Number(a.deadline - b.deadline));
    for (const entry of due) {
      this.#pending.delete(entry);
      entry.wake();
    }
    return Result.ok();
  };
}

/**
 * Create a {@link ManualClock}.
 *
 * @category construction
 */
export const manual = (start?: Temporal.Instant): ManualClock => new ManualClock(start);
