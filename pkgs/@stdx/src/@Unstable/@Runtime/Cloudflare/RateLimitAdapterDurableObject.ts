/**
 * `RateLimiter` adapter over a Durable Object namespace: exact fixed-window counts, shared by every
 * Worker and location.
 *
 * Each key gets its own object (`idFromName(prefix + key)`), which handles one call at a time, so
 * the check and the increment cannot interleave. Counts are written to the object's storage before
 * it answers, and an alarm deletes them when the window ends, so idle keys leave nothing behind.
 * A single hot key is limited by what one object can handle; spread load across keys.
 *
 * Setup: re-export {@link RateLimitDurableObject} from your Worker and bind it.
 *
 * ```jsonc
 * // wrangler.jsonc
 * "durable_objects": { "bindings": [{ "name": "RATE_LIMITS", "class_name": "RateLimitDurableObject" }] },
 * "migrations": [{ "tag": "v1", "new_sqlite_classes": ["RateLimitDurableObject"] }]
 * ```
 *
 * @example
 * ```ts
 * import { RateLimiter } from "@d4ario0/stdx/Unstable";
 * import { RateLimitAdapterDurableObject } from "@d4ario0/stdx/Unstable/Runtime/Cloudflare";
 * export { RateLimitDurableObject } from "@d4ario0/stdx/Unstable/Runtime/Cloudflare";
 *
 * export default {
 *   async fetch(request: Request, env: { RATE_LIMITS: DurableObjectNamespace }) {
 *     const limiter = RateLimiter.make("Login", RateLimitAdapterDurableObject(env.RATE_LIMITS, {
 *       limit: 5, windowSeconds: 60, prefix: "login:",
 *     }));
 *     const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
 *     const allowed = await limiter.allow(ip);
 *     return allowed.ok && allowed.value ? new Response("ok") : new Response("slow down", { status: 429 });
 *   },
 * };
 * ```
 * @module
 */
import type { DurableObjectNamespace, DurableObjectState } from "@cloudflare/workers-types";
import { Clock } from "../../../Async/index.ts";
import { Json } from "../../../Encoding/index.ts";
import { isSafeInteger } from "../../../Num.ts";
import type { RateLimiterArgs } from "../../RateLimiter.ts";

/**
 * Options for {@link RateLimitAdapterDurableObject}.
 * @category configuration
 */
export interface RateLimitAdapterDurableObjectOptions {
  /** Units allowed per window. */
  readonly limit: number;
  /** Window length in seconds. */
  readonly windowSeconds: number;
  /** Prepended to every key before it names an object, so several limiters can share one namespace. */
  readonly prefix?: string;
}

/** What the adapter sends. The quota travels with each call, so the object needs no configuration. */
interface AllowRequest {
  readonly cost: number;
  readonly limit: number;
  readonly windowSeconds: number;
}

interface Window {
  used: number;
  resetAt: number;
}

const isAllowRequest = (value: unknown): value is AllowRequest =>
  typeof value === "object" && value !== null &&
  [(value as AllowRequest).cost, (value as AllowRequest).limit, (value as AllowRequest).windowSeconds]
    .every(n => isSafeInteger(n) && n > 0);

const windowKey = "window";

/**
 * The Durable Object class behind {@link RateLimitAdapterDurableObject}. Re-export it from the
 * Worker and bind it; do not call it directly. One instance holds one key's window.
 *
 * It uses the `fetch` interface rather than RPC, so it needs no `cloudflare:workers` import.
 *
 * @category construction
 */
export class RateLimitDurableObject {
  readonly #state: DurableObjectState;

  constructor(state: DurableObjectState, _env: unknown) {
    this.#state = state;
  }

  async fetch(request: Request): Promise<Response> {
    const body = Json.parse(await request.text()).getOrNull();
    if (request.method !== "POST" || !isAllowRequest(body)) {
      return new Response("Expected POST with { cost, limit, windowSeconds } as positive integers", { status: 400 });
    }
    const { cost, limit, windowSeconds } = body;
    const storage = this.#state.storage;
    const now = Clock.now().epochMilliseconds;
    let window = await storage.get<Window>(windowKey);
    if (!window || window.resetAt <= now) {
      window = { used: 0, resetAt: now + windowSeconds * 1000 };
      await storage.setAlarm(window.resetAt);
    }
    const allowed = window.used + cost <= limit;
    if (allowed) {
      window.used += cost;
      await storage.put(windowKey, window);
    }
    return Response.json({ allowed });
  }

  /** The window is over: drop its state so idle keys cost no storage. */
  async alarm(): Promise<void> {
    const window = await this.#state.storage.get<Window>(windowKey);
    if (window && window.resetAt > Clock.now().epochMilliseconds) {
      await this.#state.storage.setAlarm(window.resetAt);
      return;
    }
    await this.#state.storage.deleteAll();
  }
}

/**
 * Create the adapter. Fixed windows start at a key's first call; a denied call consumes nothing,
 * matching `MemoryRateLimitAdapter`. The object only answers after its count is stored.
 *
 * @category construction
 */
export function RateLimitAdapterDurableObject(
  namespace: DurableObjectNamespace,
  options: RateLimitAdapterDurableObjectOptions,
): RateLimiterArgs {
  const { limit, windowSeconds, prefix = "" } = options;
  return {
    limit,
    windowSeconds,
    allow: async (key, cost) => {
      const stub = namespace.get(namespace.idFromName(prefix + key));
      const request: AllowRequest = { cost, limit, windowSeconds };
      const response = await stub.fetch("https://rate-limit.internal/allow", {
        method: "POST",
        body: Json.stringify(request).getOrThrow(),
      });
      if (!response.ok) throw new Error(`RateLimitDurableObject answered ${response.status}: ${await response.text()}`);
      const answer = Json.parse(await response.text()).getOrThrow() as { allowed?: unknown };
      if (typeof answer.allowed !== "boolean") throw new Error("RateLimitDurableObject answered without `allowed`");
      return answer.allowed;
    },
  };
}
