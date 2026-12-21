/**
 * `EmailClient` adapter over a Cloudflare Email Service `send_email` binding (`env.EMAIL`), using
 * the structured `send()` call, not raw MIME. Configure the binding in Wrangler
 * (`"send_email": [{ "name": "EMAIL" }]`) and onboard the sender domain first.
 *
 * Provider error codes map to the email errors: `E_RATE_LIMIT_EXCEEDED` and
 * `E_DAILY_LIMIT_EXCEEDED` to `EmailRateLimitedError`, `E_INTERNAL_SERVER_ERROR` and
 * `E_EMAIL_SENDING_NOT_READY` to `EmailUnavailableError`, every other `E_*` code to
 * `EmailRejectedError`. The original code is kept on `code`. Errors without a code (the
 * `TypeError` the binding throws for a malformed argument) pass through unchanged.
 *
 * Service limits the adapter leaves to the binding: 50 recipients across to, cc and bcc,
 * 32 attachments, 25 MiB per message, and an allowlist of custom headers.
 *
 * @example
 * ```ts
 * import { EmailClient } from "@d4ario0/stdx/Unstable";
 * import { EmailAdapterWorkers } from "@d4ario0/stdx/Unstable/Runtime/Cloudflare";
 *
 * export default {
 *   async fetch(request: Request, env: { EMAIL: SendEmail }) {
 *     const mail = EmailClient.make("Mail", EmailAdapterWorkers(env.EMAIL), { from: "Tickets <tickets@example.com>" });
 *     const sent = await mail.send({
 *       to: "ada@example.com",
 *       subject: "Your ticket",
 *       text: "See you there.",
 *     });
 *     return Response.json(sent.ok ? sent.value : { error: sent.error.message }, { status: sent.ok ? 200 : 502 });
 *   },
 * };
 * ```
 * @module
 */
import type { EmailAddress as WorkersEmailAddress, EmailMessageBuilder, SendEmail } from "@cloudflare/workers-types";
import type { EmailAddress } from "../../Email/EmailAddress.ts";
import { EmailRateLimitedError, EmailRejectedError, EmailUnavailableError } from "../../Email/EmailError.ts";
import type { EmailMessage } from "../../Email/EmailMessage.ts";
import type { EmailClientArgs } from "../../Email/EmailClient.ts";

const rateLimited = new Set(["E_RATE_LIMIT_EXCEEDED", "E_DAILY_LIMIT_EXCEEDED"]);
const unavailable = new Set(["E_INTERNAL_SERVER_ERROR", "E_EMAIL_SENDING_NOT_READY"]);

// The binding wants both `name` and `email` in an object, or a plain string without a name.
const address = (a: EmailAddress): string | WorkersEmailAddress => (a.name ? { email: a.email, name: a.name } : a.email);

const toBuilder = (m: EmailMessage): EmailMessageBuilder => {
  const builder = {
    from: address(m.from),
    subject: m.subject,
    ...(m.to.length > 0 && { to: m.to.map(address) }),
    ...(m.cc.length > 0 && { cc: m.cc.map(address) }),
    ...(m.bcc.length > 0 && { bcc: m.bcc.map(address) }),
    ...(m.replyTo && { replyTo: address(m.replyTo) }),
    ...(m.text !== undefined && { text: m.text }),
    ...(m.html !== undefined && { html: m.html }),
    ...(Object.keys(m.headers).length > 0 && { headers: { ...m.headers } }),
    ...(m.attachments.length > 0 && {
      attachments: m.attachments.map(a => ({
        filename: a.filename,
        type: a.contentType,
        // workers-types declares its own ArrayBufferView; a Uint8Array is one in a Worker.
        content: a.content as unknown as ArrayBuffer,
        ...(a.disposition === "inline"
          ? { disposition: "inline" as const, contentId: a.contentId }
          : { disposition: "attachment" as const }),
      })),
    }),
  };
  // EmailMessage.parse guarantees a recipient, which the binding's union type cannot see.
  return builder as EmailMessageBuilder;
};

const classify = (error: unknown): unknown => {
  const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
  if (code === undefined || !code.startsWith("E_")) return error;
  const fields = { message: (error as Error).message, code, cause: error };
  if (rateLimited.has(code)) return new EmailRateLimitedError(fields);
  if (unavailable.has(code)) return new EmailUnavailableError(fields);
  return new EmailRejectedError(fields);
};

/**
 * Create the adapter from the binding. It provides `send` only: the binding has no batches,
 * scheduling, cancelling or idempotency keys, so the client has none of those either. The binding
 * takes no `AbortSignal`, so a caller's `signal` does not stop a send in flight.
 * @category construction
 */
export function EmailAdapterWorkers(binding: SendEmail): Pick<EmailClientArgs, "send"> {
  return {
    send: async message => {
      try {
        const { messageId } = await binding.send(toBuilder(message));
        return { messageId };
      } catch (error) {
        throw classify(error);
      }
    },
  };
}
