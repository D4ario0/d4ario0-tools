/**
 * Native `fetch` that returns errors as values. The body is never read and every status,
 * including 4xx and 5xx, is a successful `Response`. On top of `RequestInit` it adds `{name}`
 * URL parameters, authorization, retries and a timeout.
 *
 * @example
 * ```ts
 * import { Fetch } from "@d4ario0/stdx/http";
 *
 * const controller = new AbortController();
 * const res = await Fetch("https://api.example.com/users/{id}", {
 *   params: { id: 42 },
 *   query: { tag: ["a", "b"], page: 2 },
 *   auth: { type: "bearer", token: () => "token" },
 *   retry: { type: "linear", attempts: 3, delay: 100 },
 *   signal: controller.signal,
 *   timeout: 5_000,
 * });
 * if (res.ok) console.log(res.value.status);
 * else console.error(res.error._tag);
 * ```
 *
 * @module
 */
import { Result, type AsyncResult } from "../Result.ts";
import { isPanic } from "../Data/TaggedErrors.ts";
import * as Base64 from "../Encoding/Base64.ts";
import * as Clock from "../Async/Clock.ts";
import * as Schedule from "../Async/Schedule.ts";
import { reveal, type Redacted } from "../Logging/Redacted.ts";
import { parse as parseUrl, type Query } from "../Url.ts";
import { withQuery } from "../_internal/http/request.ts";
import { AbortError, FetchError, TimeoutError, BadUrlError } from "./HttpError.ts";

type Secret = string | Redacted<string>;
type Value = string | number;
type Input = string | URL | Request;

/** The part before the query and fragment. Placeholders are only filled there. */
type Path<S extends string> = S extends `${infer P}#${string}` ? Path<P> : S extends `${infer P}?${string}` ? P : S;
type Keys<S extends string> = S extends `${string}{${infer K}}${infer Rest}` ? K | Keys<Rest> : never;
type PathParams<S extends string> = Keys<Path<S>>;

/** Types for {@link Fetch}. */
export declare namespace Fetch {
  /** Sets `Authorization` unless the request already has one. A token function runs on every attempt. */
  type Auth =
    | { type: "bearer"; token: Secret | (() => Secret | Promise<Secret>) }
    | { type: "basic"; username: string; password: Secret };

  interface Retry {
    /** Delay growth between retries. Defaults to `"exponential"` (doubling, capped at 30 s). */
    type?: "fixed" | "linear" | "exponential";
    /** Total attempts, including the first. */
    attempts: number;
    /** Base delay in milliseconds. Defaults to 250. */
    delay?: number;
    /**
     * Multiply each delay by a random fraction in `[0, 1)` (full jitter) so clients do not retry
     * in lockstep. Defaults to `true`. Pass a function returning `[0, 1)` for deterministic tests.
     */
    jitter?: boolean | (() => number);
    /** Retry this response? Defaults to statuses 408, 429, 500, 502, 503 and 504. */
    shouldRetry?(response: Response): boolean | Promise<boolean>;
    /**
     * Called before each retry wait with what failed: the `response` that asked for a retry, or
     * the network `error`. A call that ends `Ok` after retries is otherwise silent, so log here.
     */
    onRetry?(event: RetryEvent): void;
  }

  /** A failed attempt that is about to be retried. `retry` starts at 1; `delay` is in milliseconds. */
  type RetryEvent = { retry: number; delay: number } & (
    | { response: Response; error?: undefined }
    | { response?: undefined; error: FetchError }
  );

  interface Options extends RequestInit {
    auth?: Auth;
    /**
     * Retries transient statuses and network failures. Applies only to idempotent methods
     * (GET, HEAD, OPTIONS, PUT, DELETE) or requests with an `Idempotency-Key` header, and never
     * to a `ReadableStream` body.
     */
    retry?: Retry;
    /**
     * Cancels the call, its retries and its backoff waits with an {@link AbortError}. Defaults to the
     * signal of a `Request` input. Combined with `timeout`; whichever fires first decides the error.
     */
    signal?: AbortSignal | null;
    /**
     * Merged into the URL's query with `Url.withQuery`: arrays repeat the key, `null` removes it,
     * `undefined` leaves it alone. Keys already in the URL are replaced.
     */
    query?: Query;
    /** Milliseconds for the whole call, retries and waits included. Gives a {@link TimeoutError}. */
    timeout?: number;
    /** A framework-provided or test implementation. Defaults to `globalThis.fetch`. */
    fetch?: typeof globalThis.fetch;
  }

  /** `{name}` keys in the path of a URL template; placeholders after `?` or `#` are excluded. */
  type Params<S extends string> = PathParams<S>;

  /** `params` is required when the path of a URL literal has `{name}` placeholders. */
  type Args<U extends Input> = U extends string
    ? string extends U
      ? [options?: Options & { params?: Record<string, Value> }]
      : [PathParams<U>] extends [never]
        ? [options?: Options]
        : [options: Options & { params: Record<PathParams<U>, Value> }]
    : [options?: Options];

  type Error = FetchError | AbortError | TimeoutError | BadUrlError | Schedule.InvalidPolicy;
}

const idempotent = new Set(["GET", "HEAD", "OPTIONS", "PUT", "DELETE"]);
const transient = new Set([408, 429, 500, 502, 503, 504]);

/**
 * Send a request. Any HTTP status is `Ok`; only failures to get a response are errors.
 *
 * - `params` fills `{name}` placeholders in the path of a string URL, percent-encoded.
 * - A string URL fails with {@link BadUrlError}, before anything is sent, when a path value is
 *   missing, empty, `.` or `..`, a placeholder sits in the query or fragment, a `{name}` is left
 *   unfilled, or the string does not parse. Relative URLs are allowed. Write a literal brace as
 *   `%7B` / `%7D`.
 * - `query` is merged into the query after the path is filled. It also works with `URL` and
 *   `Request` inputs.
 * - Network failures are {@link FetchError}. The caller's signal gives {@link AbortError};
 *   `timeout` gives {@link TimeoutError}.
 * - An invalid `retry` setting is `Schedule.InvalidPolicy`, returned before any request.
 * - A throwing `shouldRetry` or `onRetry` is a defect and rejects with a `Panic`.
 *
 * @category requests
 */
export function Fetch<const U extends Input>(input: U, ...[options]: Fetch.Args<U>): AsyncResult<Response, Fetch.Error> {
  return Result.fromAsync(run(input, options ?? {}));
}

async function run(input: Input, options: Fetch.Options & { params?: Record<string, Value> }): Promise<Result<Response, Fetch.Error>> {
  const { auth, retry, timeout, params, query, fetch: send, ...init } = options;

  let target: Input = input;
  if (typeof input === "string") {
    const checked = check(input, params ?? {});
    if (!checked.ok) return checked;
    target = checked.value;
  }
  if (query) {
    const merged = Result.try(() => withQuery(target, query), cause => new FetchError({ cause, message: "Invalid query" }));
    if (!merged.ok) return merged;
    target = merged.value;
  }
  const request = target instanceof Request ? target : undefined;

  let timer: AbortSignal | undefined;
  try {
    timer = timeout === undefined ? undefined : AbortSignal.timeout(timeout);
  } catch (cause) {
    return Result.error(new FetchError({ cause, message: "Invalid timeout" }));
  }
  const caller = init.signal ?? request?.signal;
  const signal = timer ? (caller ? AbortSignal.any([caller, timer]) : timer) : (caller ?? undefined);
  if (signal) init.signal = signal;

  const fail = (cause: unknown) => {
    if (signal?.aborted) {
      return timer?.aborted && signal.reason === timer.reason
        ? new TimeoutError({ cause, message: "Request timed out" })
        : new AbortError({ cause, message: "Request aborted" });
    }
    return new FetchError({ cause, message: "Fetch failed" });
  };

  const once = async (replay: boolean): Promise<Result<Response, FetchError | AbortError | TimeoutError>> => {
    try {
      const sent = auth ? { ...init, headers: await authorize(init.headers ?? request?.headers, auth) } : init;
      const to = request ? (replay ? request.clone() : request) : (target as string | URL);
      return Result.ok(await (send ? send(to, sent) : globalThis.fetch(to, sent)));
    } catch (cause) {
      if (isPanic(cause)) throw cause;
      return Result.error(fail(cause));
    }
  };

  if (!retry) return once(false);
  const method = (init.method ?? request?.method ?? "GET").toUpperCase();
  const keyed = new Headers(init.headers ?? request?.headers).has("idempotency-key");
  if (!(idempotent.has(method) || keyed) || init.body instanceof ReadableStream) return once(false);

  const policy = schedule(retry);
  if (!policy.ok) return policy;
  const shouldRetry = retry.shouldRetry ?? ((response: Response) => transient.has(response.status));
  const { onRetry } = retry;
  let discarded: Response | undefined;
  const outcome = await Schedule.retry(
    Schedule.whileError(policy.value, error => error instanceof Retryable || error instanceof FetchError),
    async () => {
      // Release the body of the response we are retrying past.
      void discarded?.body?.cancel().catch(() => {});
      discarded = undefined;
      const sent = await once(true);
      if (!sent.ok || !(await shouldRetry(sent.value))) return sent;
      discarded = sent.value;
      return Result.error(new Retryable(sent.value));
    },
    {
      clock: { sleep: delay => Clock.sleep(delay, signal) },
      // whileError above only retries Retryable and FetchError, so nothing else reaches onRetry.
      onRetry: onRetry && (({ retry: n, delay, error }) =>
        onRetry(error instanceof Retryable
          ? { retry: n, delay, response: error.response }
          : { retry: n, delay, error: error as FetchError })),
    },
  );
  if (outcome.ok) return outcome;
  const error = outcome.error;
  if (error instanceof Retryable) return Result.ok(error.response);
  if (error instanceof Clock.Interrupted) return Result.error(fail(error));
  // Delays come from a validated schedule, so InvalidDuration means a defect upstream.
  if (error instanceof Clock.InvalidDuration) return Result.error(new FetchError({ cause: error, message: "Retry wait failed" }));
  return Result.error(error);
}

/** The last response asked for a retry. Never leaves this module. */
class Retryable {
  constructor(readonly response: Response) {}
}

function schedule({ type = "exponential", attempts, delay = 250, jitter = true }: Fetch.Retry) {
  const options = { retries: attempts - 1 };
  const base =
    type === "fixed" ? Schedule.fixed(delay, options)
    : type === "exponential" ? Schedule.exponential(delay, { ...options, maxDelay: 30_000 })
    : Schedule.fixed(delay, options).map(
        fixed => (retry: number) => (fixed(retry, undefined) === undefined ? undefined : delay * retry),
      );
  if (jitter === false) return base;
  return jitter === true ? Schedule.jitter(base) : Schedule.jitter(base, jitter);
}

async function authorize(init: HeadersInit | undefined, auth: Fetch.Auth): Promise<Headers> {
  const headers = new Headers(init);
  if (headers.has("authorization")) return headers;
  if (auth.type === "basic") {
    headers.set("authorization", "Basic " + Base64.encode(auth.username + ":" + reveal(auth.password)));
  } else {
    const token = reveal(typeof auth.token === "function" ? await auth.token() : auth.token);
    if (token) headers.set("authorization", "Bearer " + token);
  }
  return headers;
}

const placeholder = /\{([^{}]+)\}/g;

function check(template: string, params: Record<string, Value>): Result<string, BadUrlError> {
  const end = template.search(/[?#]/);
  let error: BadUrlError | undefined;
  const bad = (message: string, param?: string) => (error ??= new BadUrlError({ url: template, param, message }));
  const url = template.replace(placeholder, (match, name: string, offset: number) => {
    if (end !== -1 && offset > end) {
      bad(`Placeholder {${name}} is outside the path; use the query option`, name);
      return match;
    }
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    const text = value === undefined ? "" : String(value);
    if (text === "" || text === "." || text === "..") {
      bad(value === undefined ? `Missing path parameter: ${name}` : `Invalid path parameter: ${name}`, name);
      return match;
    }
    return encodeURIComponent(text);
  });
  if (error) return Result.error(error);
  if (url.includes("{") || url.includes("}")) return Result.error(bad("Unbalanced brace in URL; write a literal brace as %7B or %7D"));
  // The base only makes relative references parse; the URL sent is unchanged.
  const parsed = parseUrl(url, globalThis.location?.href ?? "http://relative.invalid");
  if (!parsed.ok) return Result.error(bad("Invalid URL"));
  return Result.ok(url);
}
