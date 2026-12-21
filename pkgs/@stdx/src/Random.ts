/**
 * Random numbers, choices and shuffles. The default generator is `Math.random`, so it is fine for jitter,
 * sampling and games but not for secrets: use `Crypto.SecureRandom` for tokens and keys.
 *
 * `Random.withSeed(seed)` returns an independent generator that repeats the same sequence for the same seed,
 * which makes tests and simulations reproducible without touching the default generator. A number seed and
 * its string form share a sequence (`42` and `"42"`). `nextBetween` and `nextIntBetween` return a
 * `Result` and fail with `InvalidRangeError` for an empty or inverted range; `choice` returns `undefined` for an
 * empty collection. `shuffle` returns a shuffled copy and leaves its input alone.
 *
 * @example
 * ```ts
 * import { Random } from "@d4ario0/stdx";
 * const dice = Random.withSeed("game");
 * dice.nextIntBetween(1, 6).getOrThrow(); // an integer from 1 through 6
 * ```
 *
 * @module
 */
import { uniformInt } from "./_internal/uniformInt.ts";
import { Result } from "./Result.ts";
import { TaggedError } from "./Data/TaggedErrors.ts";

/**
 * The bounds are invalid or contain no eligible value.
 *
 * @category errors
 */
export class InvalidRangeError extends /* @__PURE__ */ TaggedError("Random.InvalidRangeError")<{
  min: number;
  max: number;
  message: string;
}> {}

/**
 * Options for {@link nextIntBetween}.
 *
 * @category configuration
 */
export interface IntOptions {
  /** Exclude the rounded upper endpoint. Both endpoints are included by default. */
  readonly halfOpen?: boolean;
}

const wordSize = 0x1_0000_0000; // 2 ** 32

function generator(draw: () => number) {
  const word = () => Math.floor(draw() * wordSize);

  const integer = (low: number, high: number) => uniformInt(word, low, high);

  /** Choose one item, consuming a general iterable in one pass. */
  function choice<const T extends readonly [unknown, ...unknown[]]>(elements: T): T[number];
  function choice<T>(elements: Iterable<T>): T | undefined;
  function choice<T>(elements: Iterable<T>): T | undefined {
    if (Array.isArray(elements) && elements.length) return elements[integer(0, elements.length - 1)];
    let count = 0;
    let selected: T | undefined;
    for (const element of elements) {
      if (integer(0, count++) === 0) selected = element;
    }
    return selected;
  }

  return {
    /** Draw a fraction in [0, 1). */
    next: () => draw(),
    /** Draw true or false with equal probability. */
    nextBoolean: () => draw() < 0.5,
    /** Sample the entire safe-integer range, including both endpoints. */
    nextInt: () => integer(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),

    /** Sample a finite half-open range. */
    nextBetween(min: number, max: number): Result<number, InvalidRangeError> {
      if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
        return Result.error(new InvalidRangeError({ min, max, message: "Expected finite bounds with min < max" }));
      }
      const u = draw();
      const width = max - min;
      const value = Number.isFinite(width) ? min + width * u : min * (1 - u) + max * u;
      // Rounding can reach the excluded endpoint, especially for adjacent floats.
      return Result.ok(value >= max ? min : value);
    },

    /** Round bounds inward and sample an integer. */
    nextIntBetween(min: number, max: number, options?: IntOptions): Result<number, InvalidRangeError> {
      const low = Math.ceil(min);
      const high = Math.floor(max) - (options?.halfOpen ? 1 : 0);
      if (!Number.isSafeInteger(low) || !Number.isSafeInteger(high) || low > high) {
        return Result.error(new InvalidRangeError({ min, max, message: "Expected a nonempty safe-integer range" }));
      }
      return Result.ok(integer(low, high));
    },

    choice,

    /** Shuffle a copy using Fisher–Yates. */
    shuffle<T>(elements: Iterable<T>): T[] {
      const copy = Array.from(elements);
      for (let i = copy.length - 1; i > 0; i--) {
        const j = integer(0, i);
        [copy[i], copy[j]] = [copy[j]!, copy[i]!];
      }
      return copy;
    },
  };
}

/**
 * An independent source with the same sampling methods as the module.
 *
 * @category types
 */
export type Random = ReturnType<typeof generator>;

/**
 * Create an isolated, repeatable sequence. Each call starts at the beginning
 * of the sequence for that seed and leaves the default generator untouched.
 * @param seed - A string or number. Numbers use their string representation, so `42` and `"42"` share a sequence.
 * @returns A generator with its own state and the same sampling methods as the module.
 * @example
 * ```ts
 * const a = Random.withSeed(42);
 * const b = Random.withSeed(42);
 * a.next() === b.next(); // true
 * ```
 * @category construction
 */
export function withSeed(seed: string | number): Random {
  const text = String(seed);
  let state = 2166136261;
  for (let i = 0; i < text.length; i++) state = Math.imul(state ^ text.charCodeAt(i), 16777619);
  // Mulberry32 with a per-instance 32-bit state.
  return generator(() => {
    state = (state + 0x6d2b79f5) | 0;
    let x = Math.imul(state ^ (state >>> 15), state | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / wordSize;
  });
}

const defaults = /* @__PURE__ */ generator(() => Math.random());

/**
 * Draw a fraction in `[0, 1)`.
 *
 * @returns The sampled value.
 * @example
 * ```ts
 * Random.next();
 * ```
 * @category sampling
 */
export const next = /* @__PURE__ */ (() => defaults.next)();
/**
 * Draw true or false with equal probability.
 *
 * @returns The sampled value.
 * @example
 * ```ts
 * Random.nextBoolean();
 * ```
 * @category sampling
 */
export const nextBoolean = /* @__PURE__ */ (() => defaults.nextBoolean)();
/**
 * Draw a safe integer, including both safe-integer endpoints.
 *
 * @returns The sampled value.
 * @example
 * ```ts
 * Random.nextInt();
 * ```
 * @category sampling
 */
export const nextInt = /* @__PURE__ */ (() => defaults.nextInt)();
/**
 * Draw a floating-point value in `[min, max)`.
 *
 * @param min - Inclusive finite lower bound.
 * @param max - Exclusive finite upper bound.
 * @returns The draw or {@link InvalidRangeError} for nonfinite bounds or `min >= max`.
 * @example
 * ```ts
 * Random.nextBetween(-1, 1).getOrThrow();
 * ```
 * @category sampling
 */
export const nextBetween = /* @__PURE__ */ (() => defaults.nextBetween)();
/**
 * Round the bounds inward before sampling an integer.
 *
 * @param min - Lower bound, rounded up.
 * @param max - Upper bound, rounded down.
 * @param options - Set `halfOpen` to exclude the rounded upper bound.
 * @returns The draw or {@link InvalidRangeError} for empty or unsafe integer ranges.
 * @example
 * ```ts
 * Random.nextIntBetween(1, 6).getOrThrow(); // 1 through 6
 * Random.nextIntBetween(0, 10, { halfOpen: true }).getOrThrow(); // 0 through 9
 * ```
 * @category sampling
 */
export const nextIntBetween = /* @__PURE__ */ (() => defaults.nextIntBetween)();
/**
 * Sample a position uniformly. Repeated values each count as separate entries.
 *
 * @param elements - A finite iterable. General iterables are consumed in one pass.
 * @returns The selected element or `undefined` for empty input.
 * @example
 * ```ts
 * Random.choice(new Set(["a", "b"]));
 * Random.choice([]); // undefined
 * ```
 * @category collections
 */
export const choice = /* @__PURE__ */ (() => defaults.choice)();
/**
 * Shuffle a copy of the input without modifying the original.
 *
 * @param elements - A finite iterable.
 * @returns A new array with all entries, including duplicates.
 * @example
 * ```ts
 * Random.shuffle([1, 2, 3]);
 * ```
 * @category collections
 */
export const shuffle = /* @__PURE__ */ (() => defaults.shuffle)();
