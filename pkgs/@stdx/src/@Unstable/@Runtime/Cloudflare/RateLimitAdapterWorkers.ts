/**
 * `RateLimiter` adapter over the Workers Rate Limiting binding (`ratelimits` in wrangler config).
 *
 * The binding enforces the limit and period configured in wrangler; `limit` and `windowSeconds`
 * here only describe them, for headers and messages. Keep them in sync with the config.
 *
 * Counts are kept per Cloudflare location and are eventually consistent, so the binding suits
 * abuse protection, not exact quotas or billing; use {@link RateLimitAdapterDurableObject} for
 * exact counts. Its weighting is looser than `MemoryRateLimitAdapter`: a call is allowed while the
 * count before it is below the limit, so a weighted call can overshoot.
 *
 * @example
 * ```ts
 * import { RateLimiter } from "@d4ario0/stdx/Unstable";
 * import { RateLimitAdapterWorkers } from "@d4ario0/stdx/Unstable/Runtime/Cloudflare";
 *
 * // wrangler.jsonc: "ratelimits": [{ "name": "SEARCH", "namespace_id": "1001", "simple": { "limit": 100, "period": 60 } }]
 * export default {
 *   async fetch(request: Request, env: { SEARCH: RateLimit }) {
 *     const limiter = RateLimiter.make("Search", RateLimitAdapterWorkers(env.SEARCH, { limit: 100, windowSeconds: 60 }));
 *     const allowed = await limiter.allow(request.headers.get("cf-connecting-ip") ?? "unknown");
 *     return allowed.ok && allowed.value ? new Response("ok") : new Response("slow down", { status: 429 });
 *   },
 * };
 * ```
 * @module
 */
import type { RateLimit } from "@cloudflare/workers-types";
import type { RateLimiterArgs } from "../../RateLimiter.ts";

/**
 * The quota configured for the binding in wrangler, for display.
 * @category configuration
 */
export interface RateLimitAdapterWorkersOptions {
  /** `simple.limit` from the wrangler config. */
  readonly limit: number;
  /** `simple.period` from the wrangler config, in seconds (Cloudflare accepts 10 or 60). */
  readonly windowSeconds: number;
}

/**
 * Create the adapter. `cost` is passed as the binding's `delta`.
 *
 * @category construction
 */
export function RateLimitAdapterWorkers(binding: RateLimit, options: RateLimitAdapterWorkersOptions): RateLimiterArgs {
  return {
    limit: options.limit,
    windowSeconds: options.windowSeconds,
    allow: async (key, cost) => (await binding.limit({ key, delta: cost })).success,
  };
}
