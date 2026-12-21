/**
 * In-process adapter for `RateLimiter.make`, for tests and single-process servers. It is a fixed-window
 * counter per key: a call is allowed when the units used in the current window plus its `cost` stay within
 * `limit`, and a window lasts `windowSeconds`. A denied call consumes nothing. Windows start at the first call
 * for a key, so a burst at a window boundary can reach twice the limit. State lives in memory, so it resets on
 * restart and is not shared between processes.
 *
 * @example
 * ```ts
 * import { MemoryRateLimitAdapter, RateLimiter } from "@d4ario0/stdx/Unstable";
 *
 * const limiter = RateLimiter.make("Api", MemoryRateLimitAdapter({ limit: 3, windowSeconds: 1 }));
 * await limiter.allow("k", { cost: 2 }); // Ok(true)
 * ```
 *
 * @module
 */
import { Clock } from "../Async/index.ts";
import type { RateLimiterArgs } from "./RateLimiter.ts";

/**
 * Options for {@link MemoryRateLimitAdapter}.
 * @category configuration
 */
export interface MemoryRateLimitAdapterOptions {
  /** Units allowed per window. */
  readonly limit: number;
  readonly windowSeconds: number;
  /** Source of wall-clock time. Defaults to `Clock.system`; pass `Clock.manual()` in tests. */
  readonly clock?: Pick<Clock.Clock, "now">;
}

/**
 * Fixed-window adapter. A call is allowed only when `used + cost` stays within `limit`, and a denied
 * call consumes nothing. Windows start at the first call for a key, so a burst at a window boundary
 * can reach twice the limit. Expired windows are replaced on the next call for that key, not swept.
 * Cloudflare's binding is looser: it allows a call while the count before the call is below the limit,
 * so a weighted call can overshoot.
 *
 * @category construction
 */
export function MemoryRateLimitAdapter(options: MemoryRateLimitAdapterOptions): RateLimiterArgs {
  const { limit, windowSeconds, clock = Clock.system } = options;
  const now = () => clock.now().epochMilliseconds;
  const windows = new Map<string, { used: number; resetAt: number }>();

  return {
    limit,
    windowSeconds,
    allow: async (key, cost) => {
      const at = now();
      let window = windows.get(key);
      if (!window || window.resetAt <= at) {
        window = { used: 0, resetAt: at + windowSeconds * 1000 };
        windows.set(key, window);
      }
      if (window.used + cost > limit) return false;
      window.used += cost;
      return true;
    },
  };
}
