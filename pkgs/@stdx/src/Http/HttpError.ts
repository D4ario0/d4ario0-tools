/**
 * Every failure the HTTP modules can return, with groups to match them by. Each is a tagged error, so
 * `error.match` or a `_tag` check tells them apart.
 *
 * - `RequestError`: the request itself failed: an invalid retry policy, `FetchError` (transport),
 *   `TimeoutError`, `AbortError` or a JSON encoding error.
 * - `ResponseError`: the server answered with a non-2xx status: `BadRequestError`, `UnauthorizedError`,
 *   `ForbiddenError`, `NotFoundError`, `ConflictError`, `UnprocessableContentError`, `TooManyRequestsError`,
 *   `BadGatewayError`, `ServiceUnavailableError`, `GatewayTimeoutError`, or `StatusError` for any other status.
 *   They keep the unread `response`.
 * - `JsonRequestError`: a `RequestError`, a `ResponseError` or a `ReadError` while reading the body.
 * - `CookiesError` and `MediaTypeParseError` come from the cookie and media type helpers.
 *
 * `isHttpError` is true for these and false for JSON, schedule and schema errors, which belong to other
 * modules.
 *
 * @example
 * ```ts
 * import { Url, isHttpError } from "@d4ario0/stdx";
 *
 * const result = Url.parse("/missing-base");
 * if (!result.ok && isHttpError(result.error)) console.log(result.error._tag); // "Url.ParseError"
 * ```
 *
 * @module
 */
import type { InvalidPolicy } from "../Async/Schedule.ts";
import { TaggedError } from "../Data/TaggedErrors.ts";
import { ParseError as UrlParseError } from "../Url.ts";
export { UrlParseError };

import { JsonError } from "../Encoding/Json.ts";
export { JsonError };

/**
 * The validation failure carried by {@link CookiesError}. A malformed Unicode value
 * preserves the original `URIError` in `cause`.
 *
 * - `InvalidCookieName` or `InvalidCookieValue` identifies a bad name or encoding failure.
 * - `InvalidCookieDomain`, `InvalidCookiePath`, `InvalidCookieExpires` and `InvalidCookieSameSite` identify invalid attributes.
 * - `CookieInfinityMaxAge` covers either infinity. Other values that fail the safe integer check produce `InvalidCookieMaxAge`.
 *
 * @category errors
 */
export class CookiesErrorReason extends Error {
  readonly _tag:
    | "InvalidCookieName"
    | "InvalidCookieValue"
    | "InvalidCookieDomain"
    | "InvalidCookiePath"
    | "CookieInfinityMaxAge"
    | "InvalidCookieMaxAge"
    | "InvalidCookieExpires"
    | "InvalidCookieSameSite";

  constructor(options: { _tag: CookiesErrorReason["_tag"]; cause?: unknown }) {
    super(options._tag, { cause: options.cause });
    this._tag = options._tag;
  }
}

/**
 * Returned by `RequestCookieJar.applyTo` when a `Set-Cookie` header cannot be written.
 * Use `reason._tag` to distinguish failures.
 *
 * @example
 * ```ts
 * const jar = Cookies.CookieJar.fromHeader(null);
 * jar.set("theme", "dark", { path: "account" });
 * const result = jar.applyTo(new Headers());
 * if (!result.ok) {
 *   result.error._tag;        // "CookiesError"
 *   result.error.reason._tag; // "InvalidCookiePath"
 * }
 * ```
 * @category errors
 */
export class CookiesError extends /* @__PURE__ */ TaggedError("CookiesError")<{
  readonly reason: CookiesErrorReason;
  message: string;
}> {
  /**
   * Create a validation error with an optional underlying cause.
   * @category construction
   */
  static fromReason(tag: CookiesErrorReason["_tag"], cause?: unknown): CookiesError {
    return new CookiesError({ reason: new CookiesErrorReason({ _tag: tag, cause }), message: tag });
  }
}

/**
 * The body could not be read: the stream errored, was aborted, or was already consumed.
 *
 * @category errors
 */
export class ReadError extends /* @__PURE__ */ TaggedError("HttpBody.ReadError")<{
  cause: unknown;
  message: string;
}> {}

/**
 * The network request failed before a response arrived (DNS, connection refused, TLS, and
 * similar). Also returned when a route call cannot build the URL or headers, or a
 * completion hook throws or rejects with a non-`Panic` error.
 *
 * @category errors
 */
export class FetchError extends /* @__PURE__ */ TaggedError("HttpClient.FetchError")<{
  cause: unknown;
  message: string;
}> {}

/**
 * The request timed out before a response arrived, including time spent retrying.
 * If the timeout interrupts a body read instead, the reader returns {@link ReadError}.
 *
 * @category errors
 */
export class TimeoutError extends /* @__PURE__ */ TaggedError("HttpClient.TimeoutError")<{
  cause: unknown;
  message: string;
}> {}

/**
 * The request was cancelled through the caller's `AbortSignal` (including one carried by a
 * `Request` input).
 *
 * @category errors
 */
export class AbortError extends /* @__PURE__ */ TaggedError("HttpClient.AbortError")<{
  cause: unknown;
  message: string;
}> {}

/**
 * `Fetch` could not build a URL from its input: a path parameter was missing, empty, `.` or `..`,
 * a `{name}` placeholder was left unfilled or sat outside the path, or the string does not parse.
 * Nothing was sent.
 *
 * @category errors
 */
export class BadUrlError extends /* @__PURE__ */ TaggedError("Fetch.BadUrlError")<{
  /** The URL as passed to `Fetch`, before parameters were filled. */
  url: string;
  /** The offending placeholder, when there is one. */
  param?: string;
  message: string;
}> {}

/**
 * The server rejected the request as malformed (400).
 *
 * @category errors
 */
export class BadRequestError extends /* @__PURE__ */ TaggedError("HttpStatus.BadRequestError")<{
  /** The unread response. */
  response: Response;
  message: string;
}> {
  /** The status code, 400. */
  readonly status = 400;
}

/**
 * Authentication is missing or invalid (401).
 *
 * @category errors
 */
export class UnauthorizedError extends /* @__PURE__ */ TaggedError("HttpStatus.UnauthorizedError")<{
  /** The unread response. */
  response: Response;
  message: string;
}> {
  /** The status code, 401. */
  readonly status = 401;
}

/**
 * The caller is authenticated but not allowed (403).
 *
 * @category errors
 */
export class ForbiddenError extends /* @__PURE__ */ TaggedError("HttpStatus.ForbiddenError")<{
  /** The unread response. */
  response: Response;
  message: string;
}> {
  /** The status code, 403. */
  readonly status = 403;
}

/**
 * The resource does not exist (404).
 *
 * @category errors
 */
export class NotFoundError extends /* @__PURE__ */ TaggedError("HttpStatus.NotFoundError")<{
  /** The unread response. */
  response: Response;
  message: string;
}> {
  /** The status code, 404. */
  readonly status = 404;
}

/**
 * The request conflicts with the current state of the resource (409).
 *
 * @category errors
 */
export class ConflictError extends /* @__PURE__ */ TaggedError("HttpStatus.ConflictError")<{
  /** The unread response. */
  response: Response;
  message: string;
}> {
  /** The status code, 409. */
  readonly status = 409;
}

/**
 * The request was well-formed but semantically invalid (422).
 *
 * @category errors
 */
export class UnprocessableContentError extends /* @__PURE__ */ TaggedError("HttpStatus.UnprocessableContentError")<{
  /** The unread response. */
  response: Response;
  message: string;
}> {
  /** The status code, 422. */
  readonly status = 422;
}

/**
 * The caller is rate limited (429). Check `response.headers.get("retry-after")`.
 *
 * @category errors
 */
export class TooManyRequestsError extends /* @__PURE__ */ TaggedError("HttpStatus.TooManyRequestsError")<{
  /** The unread response. */
  response: Response;
  message: string;
}> {
  /** The status code, 429. */
  readonly status = 429;
}

/**
 * An upstream server returned an invalid response (502). Usually safe to retry.
 *
 * @category errors
 */
export class BadGatewayError extends /* @__PURE__ */ TaggedError("HttpStatus.BadGatewayError")<{
  /** The unread response. */
  response: Response;
  message: string;
}> {
  /** The status code, 502. */
  readonly status = 502;
}

/**
 * The server is overloaded or down for maintenance (503). Check `retry-after`; usually safe to retry.
 *
 * @category errors
 */
export class ServiceUnavailableError extends /* @__PURE__ */ TaggedError("HttpStatus.ServiceUnavailableError")<{
  /** The unread response. */
  response: Response;
  message: string;
}> {
  /** The status code, 503. */
  readonly status = 503;
}

/**
 * An upstream server did not answer in time (504). Usually safe to retry.
 *
 * @category errors
 */
export class GatewayTimeoutError extends /* @__PURE__ */ TaggedError("HttpStatus.GatewayTimeoutError")<{
  /** The unread response. */
  response: Response;
  message: string;
}> {
  /** The status code, 504. */
  readonly status = 504;
}

/**
 * Any other non-2xx response: unmapped 4xx, 3xx, 5xx, and so on. Read the code from
 * `response.status`.
 *
 * @category errors
 */
export class StatusError extends /* @__PURE__ */ TaggedError("HttpClient.StatusError")<{
  /** The unread response. Read it with `HttpBody` helpers if needed. */
  response: Response;
  message: string;
}> {
  /** The status code of the response. */
  get status(): number { return this.response.status; }
}

/**
 * Every error `HttpStatus.fromResponse` can produce.
 *
 * @category errors
 */
export type ResponseError =
  | BadRequestError | UnauthorizedError | ForbiddenError | NotFoundError
  | ConflictError | UnprocessableContentError | TooManyRequestsError
  | BadGatewayError | ServiceUnavailableError | GatewayTimeoutError | StatusError;

/**
 * Failures from a request that has no body read, or that reads the response as `"response"`.
 *
 * @category errors
 */
export type RequestError = InvalidPolicy | FetchError | TimeoutError | AbortError | JsonError;

/**
 * Failures from a JSON request before optional schema validation.
 *
 * @category errors
 */
export type JsonRequestError = RequestError | ResponseError | ReadError;

/**
 * A missing or malformed Content-Type header.
 * @category errors
 */
export class MediaTypeParseError extends /* @__PURE__ */ TaggedError("MediaType.ParseError")<{
  message: string;
}> {}

const constructors = [
  MediaTypeParseError,
  CookiesError,
  ReadError,
  FetchError,
  TimeoutError,
  AbortError,
  BadUrlError,
  BadRequestError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  UnprocessableContentError,
  TooManyRequestsError,
  BadGatewayError,
  ServiceUnavailableError,
  GatewayTimeoutError,
  StatusError,
  UrlParseError,
] as const;

/**
 * HTTP-specific errors recognized by {@link isHttpError}. JSON, schedule and schema errors are
 * not included.
 * @category types
 */
export type HttpError = InstanceType<(typeof constructors)[number]>;

/**
 * Narrow an unknown value to {@link HttpError} by checking its constructor.
 * @category inspection
 */
export const isHttpError = (value: unknown): value is HttpError =>
  constructors.some(ErrorClass => value instanceof ErrorClass);
