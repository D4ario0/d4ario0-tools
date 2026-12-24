/**
 * A `Semaphore.Backend` (from `@d4ario0/stdx/async`) over a Durable Object namespace: weighted
 * permits shared by every Worker and location, for limits like "at most 5 PDF renders at once".
 *
 * One object per semaphore `name` holds the leases and handles one call at a time, so grants
 * cannot exceed the capacity.
 *
 * Read this before relying on it:
 * - **Leases expire.** A Worker can be cancelled or crash while holding permits, so every lease has
 *   a TTL (`ttl`). Expired leases stop counting and an alarm deletes them. Work inside
 *   `withPermits` must finish within the TTL.
 * - **It limits concurrency; it is not a lock.** A holder that outlives its TTL keeps running while
 *   a new holder starts. There are no fencing tokens, so do not use it where two holders at once
 *   would corrupt data.
 * - **Waiting polls.** `acquire` retries `tryAcquire` through `Schedule.retry` with full-jitter
 *   exponential backoff between `poll.min` and `poll.max`, and an `AbortSignal` interrupts the wait. Waiters are not served in order, and a
 *   request for many permits can starve behind smaller ones.
 *
 * Setup: re-export {@link SemaphoreDurableObject} from your Worker and bind it.
 *
 * ```jsonc
 * // wrangler.jsonc
 * "durable_objects": { "bindings": [{ "name": "SEMAPHORES", "class_name": "SemaphoreDurableObject" }] },
 * "migrations": [{ "tag": "v1", "new_sqlite_classes": ["SemaphoreDurableObject"] }]
 * ```
 *
 * @example
 * ```ts
 * import { Temporal } from "@d4ario0/stdx";
 * import { Semaphore } from "@d4ario0/stdx/async";
 * import { SemaphoreBackendDurableObject } from "@d4ario0/stdx/unstable/cloudflare";
 * export { SemaphoreDurableObject } from "@d4ario0/stdx/unstable/cloudflare";
 *
 * export default {
 *   async fetch(request: Request, env: { SEMAPHORES: DurableObjectNamespace }) {
 *     const renders = Semaphore.make(5, {
 *       backend: SemaphoreBackendDurableObject(env.SEMAPHORES, { name: "pdf-render", ttl: Temporal.Duration.from({ seconds: 30 }) }),
 *     }).getOrThrow();
 *     const pdf = await renders.withPermits(1, () => renderPdf(request), request.signal);
 *     return pdf.ok ? new Response(pdf.value) : new Response("busy", { status: 503 });
 *   },
 * };
 * ```
 * @module
 */
import type { DurableObjectNamespace, DurableObjectState } from "@cloudflare/workers-types";
import { Clock, Schedule } from "../../../Async/index.ts";
import * as Semaphore from "../../../Async/Semaphore.ts";
import { SecureRandom } from "../../../Crypto/index.ts";
import { Panic, TaggedError } from "../../../Data/TaggedErrors.ts";
import { Json } from "../../../Encoding/index.ts";
import * as Num from "../../../Num.ts";
import { Result } from "../../../Result.ts";

/**
 * The semaphore's Durable Object could not be reached or answered with an error.
 * @category errors
 */
export class SemaphoreBackendError extends /* @__PURE__ */ TaggedError("SemaphoreBackendDurableObject.Error")<{
  message: string;
  cause?: unknown;
}> {}

/**
 * Options for {@link SemaphoreBackendDurableObject}.
 * @category configuration
 */
export interface SemaphoreBackendDurableObjectOptions {
  /** Names the semaphore. Every Worker using the same name shares its permits. */
  readonly name: string;
  /** How long a lease counts before it is reclaimed: milliseconds or a `Temporal.Duration`. Work must finish within it. */
  readonly ttl: Clock.Delay;
  /** Backoff bounds between polls while waiting. Defaults to `{ min: 25, max: 1000 }` milliseconds. */
  readonly poll?: { readonly min: Clock.Delay; readonly max: Clock.Delay };
  /** Waits between polls. Defaults to `Clock.system`; pass `Clock.manual()` in tests. */
  readonly clock?: Pick<Clock.Clock, "sleep">;
}

type Leases = Record<string, { count: number; expiresAt: number }>;

type Call =
  | { op: "available"; capacity: number }
  | { op: "acquire"; capacity: number; count: number; ttlMs: number }
  | { op: "release"; id: string };

const positive = (n: unknown) => Num.isSafeInteger(n) && Num.isPositive(n as number);

const isCall = (value: unknown): value is Call => {
  if (typeof value !== "object" || value === null) return false;
  const call = value as Record<string, unknown>;
  switch (call.op) {
    case "available": return positive(call.capacity);
    case "acquire": return positive(call.capacity) && positive(call.count) && positive(call.ttlMs);
    case "release": return typeof call.id === "string";
    default: return false;
  }
};

const leasesKey = "leases";

/**
 * The Durable Object class behind {@link SemaphoreBackendDurableObject}. Re-export it from the
 * Worker and bind it; do not call it directly. One instance holds one semaphore's leases.
 *
 * It uses the `fetch` interface rather than RPC, so it needs no `cloudflare:workers` import.
 *
 * @category construction
 */
export class SemaphoreDurableObject {
  readonly #state: DurableObjectState;

  constructor(state: DurableObjectState, _env: unknown) {
    this.#state = state;
  }

  /** Live leases, with expired ones dropped. */
  async #leases(now: number): Promise<Leases> {
    const stored = (await this.#state.storage.get<Leases>(leasesKey)) ?? {};
    return Object.fromEntries(Object.entries(stored).filter(([, lease]) => lease.expiresAt > now));
  }

  /** Persist the leases and keep the alarm at the earliest expiry, or clear everything when none remain. */
  async #save(leases: Leases): Promise<void> {
    const expiries = Object.values(leases).map(lease => lease.expiresAt);
    if (expiries.length === 0) {
      await this.#state.storage.deleteAll();
      return;
    }
    await this.#state.storage.put(leasesKey, leases);
    await this.#state.storage.setAlarm(Math.min(...expiries));
  }

  async fetch(request: Request): Promise<Response> {
    const call = Json.parse(await request.text()).getOrNull();
    if (request.method !== "POST" || !isCall(call)) return new Response("Malformed semaphore call", { status: 400 });
    const now = Clock.now().epochMilliseconds;
    const leases = await this.#leases(now);
    const used = Num.sumBy(Object.values(leases), lease => lease.count);

    switch (call.op) {
      case "available":
        return Response.json({ available: Math.max(0, call.capacity - used) });
      case "acquire": {
        if (used + call.count > call.capacity) return Response.json({ lease: null });
        const id = SecureRandom.uuidV4().getOrThrow();
        leases[id] = { count: call.count, expiresAt: now + call.ttlMs };
        await this.#save(leases);
        return Response.json({ lease: id });
      }
      case "release":
        delete leases[call.id];
        await this.#save(leases);
        return Response.json({ released: true });
    }
  }

  /** The earliest lease expired: drop expired leases and re-arm for the next one. */
  async alarm(): Promise<void> {
    await this.#save(await this.#leases(Clock.now().epochMilliseconds));
  }
}

/** The poll found no free permits. Only `Schedule.retry` sees it. */
const busy = Symbol("busy");

const delayMs = (delay: Clock.Delay, field: string) => {
  const ms = Clock.milliseconds(delay);
  if (!ms.ok || !Num.isPositive(ms.value)) {
    throw new Panic(`SemaphoreBackendDurableObject: ${field} must be a positive delay`, ms.ok ? undefined : ms.error);
  }
  return ms.value;
};

/**
 * Create the backend factory for `Semaphore.make(capacity, { backend })`. Leases release at most
 * once; releasing twice, or after expiry, succeeds without effect.
 *
 * @throws `Panic` when `ttl` or a poll bound is not a positive delay, or `poll.min` exceeds `poll.max`.
 * @category construction
 */
export function SemaphoreBackendDurableObject(
  namespace: DurableObjectNamespace,
  options: SemaphoreBackendDurableObjectOptions,
): (capacity: number) => Semaphore.Backend<SemaphoreBackendError> {
  const { name, poll = { min: 25, max: 1000 }, clock = Clock.system } = options;
  const ttlMs = Math.ceil(delayMs(options.ttl, "ttl"));
  const [minMs, maxMs] = [delayMs(poll.min, "poll.min"), delayMs(poll.max, "poll.max")];
  if (minMs > maxMs) throw new Panic("SemaphoreBackendDurableObject: poll.min must not exceed poll.max", undefined);
  const backoff = Schedule.whileError(
    Schedule.jitter(Schedule.exponential(minMs, { retries: Number.MAX_SAFE_INTEGER, maxDelay: maxMs })),
    (error: unknown) => error === busy,
  );

  const call = <T>(body: Call): Promise<Result<T, SemaphoreBackendError>> =>
    Result.try(
      async () => {
        const stub = namespace.get(namespace.idFromName(name));
        const response = await stub.fetch("https://semaphore.internal/", { method: "POST", body: Json.stringify(body).getOrThrow() });
        const text = await response.text();
        if (!response.ok) throw new Error(`SemaphoreDurableObject answered ${response.status}: ${text}`);
        return Json.parse(text).getOrThrow() as T;
      },
      cause => new SemaphoreBackendError({ message: `Semaphore ${name}: ${body.op} failed`, cause }),
    );

  const lease = (id: string): Semaphore.Lease<SemaphoreBackendError> => {
    let released: Promise<Result<void, SemaphoreBackendError>> | undefined;
    return {
      release: () => (released ??= call<unknown>({ op: "release", id }).then(result => result.map(() => undefined))),
    };
  };

  return capacity => {
    const tryAcquire = async (count: number) =>
      (await call<{ lease: string | null }>({ op: "acquire", capacity, count, ttlMs }))
        .map(({ lease: id }) => (id === null ? undefined : lease(id)));

    return {
      available: async () => (await call<{ available: number }>({ op: "available", capacity })).map(r => r.available),
      tryAcquire,
      acquire: async (count, signal) => {
        const attempt = async (): Promise<Result<Semaphore.Lease<SemaphoreBackendError>, SemaphoreBackendError | Semaphore.Interrupted | typeof busy>> => {
          if (signal?.aborted) return Result.error(new Semaphore.Interrupted());
          const granted = await tryAcquire(count);
          if (!granted.ok) return granted;
          return granted.value ? Result.ok(granted.value) : Result.error(busy);
        };
        const waited = await Schedule.retry(backoff, attempt, { clock: { sleep: delay => clock.sleep(delay, signal) } });
        if (waited.ok) return waited;
        const error = waited.error;
        if (error instanceof SemaphoreBackendError || error instanceof Semaphore.Interrupted) return Result.error(error);
        // The wait was interrupted (Clock.Interrupted), or retries ran out, which needs 2^53 polls.
        return Result.error(new Semaphore.Interrupted());
      },
    };
  };
}
