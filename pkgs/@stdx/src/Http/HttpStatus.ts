/**
 * Use named HTTP status codes and convert responses to tagged errors for matching
 * by `_tag`. {@link fromResponse} creates an error even for a 2xx status; use
 * {@link check} to pass successful responses through.
 *
 * @example
 * ```ts
 * import { HttpStatus } from "@d4ario0/stdx";
 *
 * const err = HttpStatus.fromResponse(new Response(null, { status: 404 }));
 * const handled = err._tag === "HttpStatus.NotFoundError" ? "missing" : err;
 * ```
 *
 * @module
 */
import { Result } from "../Result.ts";
import {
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
  type ResponseError,
} from "./HttpError.ts";
export {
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
  type ResponseError,
};

/** HTTP 100. @category constants */
export const Continue = 100;

/** HTTP 101. @category constants */
export const SwitchingProtocols = 101;

/** HTTP 103. @category constants */
export const EarlyHints = 103;

/** HTTP 200. @category constants */
export const OK = 200;

/** HTTP 201. @category constants */
export const Created = 201;

/** HTTP 202. @category constants */
export const Accepted = 202;

/** HTTP 204. @category constants */
export const NoContent = 204;

/** HTTP 206. @category constants */
export const PartialContent = 206;

/** HTTP 301. @category constants */
export const MovedPermanently = 301;

/** HTTP 302. @category constants */
export const Found = 302;

/** HTTP 303. @category constants */
export const SeeOther = 303;

/** HTTP 304. @category constants */
export const NotModified = 304;

/** HTTP 307. @category constants */
export const TemporaryRedirect = 307;

/** HTTP 308. @category constants */
export const PermanentRedirect = 308;

/** HTTP 400. @category constants */
export const BadRequest = 400;

/** HTTP 401. @category constants */
export const Unauthorized = 401;

/** HTTP 403. @category constants */
export const Forbidden = 403;

/** HTTP 404. @category constants */
export const NotFound = 404;

/** HTTP 405. @category constants */
export const MethodNotAllowed = 405;

/** HTTP 406. @category constants */
export const NotAcceptable = 406;

/** HTTP 408. @category constants */
export const RequestTimeout = 408;

/** HTTP 409. @category constants */
export const Conflict = 409;

/** HTTP 410. @category constants */
export const Gone = 410;

/** HTTP 412. @category constants */
export const PreconditionFailed = 412;

/** HTTP 413. @category constants */
export const ContentTooLarge = 413;

/** HTTP 415. @category constants */
export const UnsupportedMediaType = 415;

/** HTTP 422. @category constants */
export const UnprocessableContent = 422;

/** HTTP 429. @category constants */
export const TooManyRequests = 429;

/** HTTP 500. @category constants */
export const InternalServerError = 500;

/** HTTP 501. @category constants */
export const NotImplemented = 501;

/** HTTP 502. @category constants */
export const BadGateway = 502;

/** HTTP 503. @category constants */
export const ServiceUnavailable = 503;

/** HTTP 504. @category constants */
export const GatewayTimeout = 504;

/**
 * Build the tagged error for a response's status: a specific class for 400, 401, 403, 404, 409, 422,
 * 429, 502, 503 and 504, otherwise {@link StatusError}. The response is kept unread. This does not check
 * whether the status is an error: use {@link check} for that.
 *
 * @param response - The response to describe.
 * @returns The error carrying that response.
 * @example
 * ```ts
 * const err = HttpStatus.fromResponse(new Response(null, { status: 429 }));
 * if (err._tag === "HttpStatus.TooManyRequestsError") err.response.headers.get("retry-after");
 * ```
 * @category errors
 */
export function fromResponse(response: Response): ResponseError {
  const message = `HTTP ${response.status}`;
  switch (response.status) {
    case BadRequest: return new BadRequestError({ response, message });
    case Unauthorized: return new UnauthorizedError({ response, message });
    case Forbidden: return new ForbiddenError({ response, message });
    case NotFound: return new NotFoundError({ response, message });
    case Conflict: return new ConflictError({ response, message });
    case UnprocessableContent: return new UnprocessableContentError({ response, message });
    case TooManyRequests: return new TooManyRequestsError({ response, message });
    case BadGateway: return new BadGatewayError({ response, message });
    case ServiceUnavailable: return new ServiceUnavailableError({ response, message });
    case GatewayTimeout: return new GatewayTimeoutError({ response, message });
    default: return new StatusError({ response, message });
  }
}

/**
 * Pass a 2xx response through, or fail with its {@link ResponseError}. Neither path reads the body.
 *
 * @example
 * ```ts
 * const res = HttpStatus.check(new Response(null, { status: 404 }));
 * if (!res.ok) console.log(res.error._tag); // "HttpStatus.NotFoundError"
 * ```
 * @category errors
 */
export const check = (response: Response): Result<Response, ResponseError> =>
  response.ok ? Result.ok(response) : Result.error(fromResponse(response));
