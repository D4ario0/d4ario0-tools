/**
 * Decide whether a key may proceed, over a decision callback an adapter injects. Build a limiter
 * with {@link RateLimiter.make}; `allow` returns a `Result` holding `true` when the call may proceed.
 * The adapter bag also carries the quota settings (`limit`, `windowSeconds`) so callers can read them
 * for headers or messages. Backends configured elsewhere, such as Cloudflare's rate limiting
 * binding, pass the same numbers as documentation and enforce nothing with them.
 * {@link MemoryRateLimitAdapter} is a fixed-window, in-process reference adapter.
 *
 * @example
 * ```ts
 * import { MemoryRateLimitAdapter, RateLimiter } from "@d4ario0/stdx/unstable";
 *
 * const limiter = RateLimiter.make("Api", MemoryRateLimitAdapter({ limit: 10, windowSeconds: 60 }));
 * const allowed = await limiter.allow("ip:203.0.113.7");
 * if (allowed.ok && !allowed.value) console.log(`over ${limiter.limit} per ${limiter.windowSeconds}s`);
 * ```
 * @module
 */
import { Result, type AsyncResult } from "../Result.ts";
import { isInteger } from "../Num.ts";
import { InvalidCostError } from "./Storage/PersistenceError.ts";

type NativeError = Error;

/** Resolve `true` and consume `cost` units when the call may proceed. A denied call must consume nothing. */
type AllowFn = (key: string, cost: number) => Promise<boolean>;

/**
 * What an adapter provides. `limit` and `windowSeconds` describe the quota. An adapter that
 * enforces the quota itself uses them. An adapter over a backend configured elsewhere passes the
 * configured values for display only.
 *
 * @category configuration
 */
export type RateLimiterArgs = {
  /** Units allowed per window. */
  limit: number;
  /** Window length in seconds. */
  windowSeconds: number;
  allow: AllowFn;
};

/**
 * Options accepted by {@link RateLimiter.allow}.
 * @category types
 */
export interface RateLimitOptions {
  /** Units to consume. A positive integer. Defaults to 1. */
  readonly cost?: number;
}

/**
 * The limiter returned by {@link RateLimiter.make}.
 *
 * @category types
 */
export type RateLimiter<Tag extends string = string> = {
  readonly _tag: Tag;
  /** Units allowed per window, as the adapter declared it. */
  readonly limit: number;
  /** Window length in seconds, as the adapter declared it. */
  readonly windowSeconds: number;
  /**
   * Resolve `true` when the call may proceed, consuming `cost` units. Fails with
   * {@link InvalidCostError} when `cost` is not a positive integer.
   */
  allow(key: string, options?: RateLimitOptions): AsyncResult<boolean, InvalidCostError | NativeError>;
};

/**
 * Build a rate limiter from a tag and adapter callbacks. The tag becomes `_tag`, so distinct
 * limiters have distinct types.
 *
 * @example
 * ```ts
 * import { RateLimiter } from "@d4ario0/stdx/unstable";
 *
 * type Binding = { limit(options: { key: string; delta?: number }): Promise<{ success: boolean }> };
 * const searchLimiter = (binding: Binding) => RateLimiter.make("Search", {
 *   limit: 100,
 *   windowSeconds: 60,
 *   allow: async (key, cost) => (await binding.limit({ key, delta: cost })).success,
 * });
 * ```
 *
 * @category construction
 */
export const RateLimiter = {
  make<const Tag extends string>(tag: Tag, args: RateLimiterArgs): RateLimiter<Tag> {
    return {
      _tag: tag,
      limit: args.limit,
      windowSeconds: args.windowSeconds,
      allow: (key, { cost = 1 } = {}) =>
        Result.try(async () =>
          isInteger(cost) && cost > 0
            ? Result.ok(await args.allow(key, cost))
            : Result.error(new InvalidCostError({ message: "cost must be a positive integer" })),
        ),
    };
  },
};
