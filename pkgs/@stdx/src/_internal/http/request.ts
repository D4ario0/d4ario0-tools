import { encode } from "../../Encoding/Base64.ts";
import type { Result } from "../../Result.ts";
import { exponential, whileError, type Schedule, type InvalidPolicy } from "../../Async/Schedule.ts";

import { withQuery as editQuery, type Query } from "../../Url.ts";
export type { Query } from "../../Url.ts";

/**
 * Configure authorization when the request has no `Authorization` header.
 * @category configuration
 */
export type Auth =
  | { type: "Bearer"; token: string | (() => string | undefined | Promise<string | undefined>) }
  | { type: "Basic"; username: string; password: string }
  | { type: "Custom"; prefix: string; value: string };

/**
 * Request metadata available to hooks on each attempt.
 * @category types
 */
export interface RequestContext {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly signal?: AbortSignal | null;
  /** One-based, including the initial request. */
  readonly attempt: number;
}

type Awaitable = void | Promise<void>;
export interface TransportHooks {
  onRequest?(context: RequestContext): Awaitable;
  onResponse?(context: RequestContext & { response: Response }): Awaitable;
  onRetry?(context: RequestContext & { response?: Response; cause?: unknown; delay: number }): Awaitable;
}

type Policy = Schedule<Response | undefined>;
/**
 * Retry count, schedule or result of constructing a schedule.
 * @category configuration
 */
export type Retry = number | Policy | Result<Policy, InvalidPolicy>;

export async function authorize(headers: Headers, auth: Auth) {
  if (headers.has("authorization")) return;
  switch (auth.type) {
    case "Bearer": {
      const token = typeof auth.token === "function" ? await auth.token() : auth.token;
      if (token) headers.set("authorization", "Bearer " + token);
      break;
    }
    case "Basic":
      headers.set("authorization", "Basic " + encode(auth.username + ":" + auth.password));
      break;
    case "Custom":
      headers.set("authorization", auth.prefix + " " + auth.value);
  }
}

export function withQuery(input: string | URL | Request, query: Query) {
  if (input instanceof Request) return new Request(editQuery(input.url, query), input);
  return editQuery(input, query);
}

/** Validate the schedule before dispatch and retry only transient failures. */
export function retryPolicy(retry: Retry) {
  const policy = typeof retry === "number"
    ? exponential(250, { retries: retry, maxDelay: 30_000 })
    : retry;
  return whileError<Response | undefined>(policy, response =>
    !response || [408, 429, 500, 502, 503, 504].includes(response.status),
  );
}
