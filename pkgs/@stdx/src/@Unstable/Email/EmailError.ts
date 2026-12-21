/**
 * The errors of the email modules, each a tagged class with an `Email.` tag:
 *
 * - `InvalidEmailAddressError`: an address that `EmailAddress.parse` rejected.
 * - `InvalidEmailMessageError`: a message that `EmailMessage.parse` rejected (no recipient, no body,
 *   a line break in the subject or a header, an inline attachment without a `contentId`, ...).
 * - `EmailRejectedError`: the provider refused the message and will refuse it again. Do not retry.
 * - `EmailRateLimitedError`: the provider is throttling. Retry after `retryAfter` when present.
 * - `EmailUnavailableError`: the provider failed in a way that may pass. Retry with backoff.
 *
 * Adapters throw the last three; {@link isTransientEmailError} picks the ones worth retrying.
 *
 * @example
 * ```ts
 * import type { SendEmail } from "@cloudflare/workers-types";
 * import { Schedule } from "@d4ario0/stdx";
 * import { EmailClient, isTransientEmailError } from "@d4ario0/stdx/Unstable";
 * import { EmailAdapterWorkers } from "@d4ario0/stdx/Unstable/Runtime/Cloudflare";
 *
 * declare const env: { EMAIL: SendEmail };
 *
 * const mail = EmailClient.make("Mail", EmailAdapterWorkers(env.EMAIL), { from: "hi@example.com" });
 * // Retry rate limits and outages three times; a rejected or invalid message fails at once.
 * const policy = Schedule.whileError(Schedule.exponential(500, { retries: 3 }), isTransientEmailError);
 * const sent = await Schedule.retry(policy, () =>
 *   mail.send({
 *     to: "ada@example.com",
 *     subject: "Hi",
 *     text: "Hello",
 *   }),
 * );
 * ```
 * @module
 */
import { TaggedError } from "../../Data/TaggedErrors.ts";

/**
 * An address that is not a plain `local@domain`, optionally with a display name.
 * @category errors
 */
export class InvalidEmailAddressError extends /* @__PURE__ */ TaggedError("Email.InvalidEmailAddressError")<{
  input: string;
  message: string;
}> {}

/**
 * A message that cannot be sent as given. `field` names the offending input, such as `subject`,
 * `headers.X-Id` or `attachments[0]`.
 * @category errors
 */
export class InvalidEmailMessageError extends /* @__PURE__ */ TaggedError("Email.InvalidEmailMessageError")<{
  field: string;
  message: string;
}> {}

/**
 * The provider refused the message, and sending it again would fail the same way: sender not
 * verified, recipient suppressed, content too large. `code` is the provider's own code.
 * @category errors
 */
export class EmailRejectedError extends /* @__PURE__ */ TaggedError("Email.EmailRejectedError")<{
  message: string;
  code?: string;
  cause?: unknown;
}> {}

/**
 * The provider is throttling the sender. `retryAfter` is in milliseconds when the provider says.
 * @category errors
 */
export class EmailRateLimitedError extends /* @__PURE__ */ TaggedError("Email.EmailRateLimitedError")<{
  message: string;
  code?: string;
  retryAfter?: number;
  cause?: unknown;
}> {}

/**
 * The provider failed in a way that may pass: an internal error, setup still in progress, a dropped
 * connection.
 * @category errors
 */
export class EmailUnavailableError extends /* @__PURE__ */ TaggedError("Email.EmailUnavailableError")<{
  message: string;
  code?: string;
  cause?: unknown;
}> {}

/**
 * Errors an adapter throws to classify a failed send. Anything else it throws reaches the caller
 * as a plain `Error`.
 * @category types
 */
export type EmailSendError = EmailRejectedError | EmailRateLimitedError | EmailUnavailableError;

/**
 * `true` for the errors a retry may fix: {@link EmailRateLimitedError} and {@link EmailUnavailableError}.
 * @category inspection
 */
export const isTransientEmailError = (error: unknown): error is EmailRateLimitedError | EmailUnavailableError =>
  error instanceof EmailRateLimitedError || error instanceof EmailUnavailableError;
