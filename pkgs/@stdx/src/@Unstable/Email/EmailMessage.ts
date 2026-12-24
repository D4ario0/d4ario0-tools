/**
 * Validate and normalize an outgoing email before any adapter sees it. {@link EmailMessage.parse}
 * parses every address, requires a recipient and a body, rejects line breaks in the subject and
 * headers (header injection) and copies the input, so adapters receive one shape and never
 * re-validate. `EmailClient.make` calls it for you; call it directly when writing a client of
 * your own.
 *
 * @example
 * ```ts
 * import { EmailMessage } from "@d4ario0/stdx/unstable";
 *
 * const message = EmailMessage.parse({
 *   from: "Tickets <tickets@example.com>",
 *   to: ["ada@example.com", "Bob <bob@example.com>"],
 *   subject: "Your ticket",
 *   text: "Attached.",
 *   attachments: [
 *     {
 *       filename: "ticket.pdf",
 *       content: new Uint8Array([37, 80, 68, 70]),
 *       contentType: "application/pdf",
 *     },
 *   ],
 * }); // Ok(EmailMessage) with every address parsed
 * ```
 * @module
 */
import { Result } from "../../Result.ts";
import { parse as parseMediaType } from "../../Http/MediaType.ts";
import { EmailAddress } from "./EmailAddress.ts";
import { InvalidEmailAddressError, InvalidEmailMessageError } from "./EmailError.ts";

/**
 * An attachment as the caller supplies it. `disposition` defaults to `"attachment"`; an
 * `"inline"` attachment needs a `contentId` for the HTML to reference as `cid:<contentId>`.
 * @category types
 */
export interface EmailAttachmentInput {
  readonly filename: string;
  readonly content: Uint8Array | ArrayBuffer;
  /** A media type such as `application/pdf`. */
  readonly contentType: string;
  readonly disposition?: "attachment" | "inline";
  readonly contentId?: string;
}

/**
 * The message accepted by {@link EmailMessage.parse} and `EmailClient.send`. At least one of
 * `to`, `cc` and `bcc`, and at least one of `text` and `html`, are required.
 * @category types
 */
export interface EmailMessageInput {
  readonly from: string | EmailAddress;
  readonly to?: string | readonly string[];
  readonly cc?: string | readonly string[];
  readonly bcc?: string | readonly string[];
  readonly replyTo?: string | EmailAddress;
  readonly subject: string;
  readonly text?: string;
  readonly html?: string;
  /** Extra headers. Names covered by a field above (`From`, `To`, `Subject`, ...) are rejected. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly attachments?: readonly EmailAttachmentInput[];
}

/**
 * A normalized attachment.
 * @category types
 */
export type EmailAttachment =
  | {
      readonly filename: string;
      readonly content: Uint8Array;
      readonly contentType: string;
      readonly disposition: "attachment";
    }
  | {
      readonly filename: string;
      readonly content: Uint8Array;
      readonly contentType: string;
      readonly disposition: "inline";
      readonly contentId: string;
    };

/**
 * A validated message, as adapters receive it. Lists are present and possibly empty.
 * @category types
 */
export interface EmailMessage {
  readonly from: EmailAddress;
  readonly to: readonly EmailAddress[];
  readonly cc: readonly EmailAddress[];
  readonly bcc: readonly EmailAddress[];
  readonly replyTo?: EmailAddress;
  readonly subject: string;
  readonly text?: string;
  readonly html?: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly attachments: readonly EmailAttachment[];
}

// RFC 5322 field-name: printable ASCII except the colon.
const headerName = /^[\x21-\x39\x3b-\x7e]+$/;
const lineBreak = /[\r\n\0]/;
const reserved = new Set(["from", "to", "cc", "bcc", "reply-to", "subject", "content-type", "mime-version"]);

const invalid = (field: string, message: string) => Result.error(new InvalidEmailMessageError({ field, message }));

const address = (field: string, input: string | EmailAddress) =>
  EmailAddress.parse(input).mapError(
    e => new InvalidEmailAddressError({ input: e.input, message: `${field}: ${e.message}` }),
  );

const list = /* @__PURE__ */ Result.fn(function* list(field: string, input: string | readonly string[] | undefined) {
  if (input === undefined) return [] as EmailAddress[];
  const items: readonly string[] = typeof input === "string" ? [input] : input;
  const out: EmailAddress[] = [];
  for (const [i, item] of items.entries()) out.push(yield* address(`${field}[${i}]`, item));
  return out;
});

const attachment = /* @__PURE__ */ Result.fn(function* attachment(field: string, input: EmailAttachmentInput) {
  const { filename, content, contentType, disposition = "attachment", contentId } = input;
  if (typeof filename !== "string" || !filename || lineBreak.test(filename)) {
    return yield* invalid(`${field}.filename`, "Expected a non-empty file name without line breaks");
  }
  if (!(content instanceof Uint8Array) && !(content instanceof ArrayBuffer)) {
    return yield* invalid(`${field}.content`, "Expected a Uint8Array or an ArrayBuffer");
  }
  if (!parseMediaType(contentType).ok) return yield* invalid(`${field}.contentType`, `Invalid media type "${contentType}"`);
  const bytes = content instanceof Uint8Array ? content : new Uint8Array(content);
  if (disposition === "attachment") {
    const plain: EmailAttachment = { filename, content: bytes, contentType, disposition };
    return plain;
  }
  if (disposition !== "inline") return yield* invalid(`${field}.disposition`, 'Expected "attachment" or "inline"');
  if (typeof contentId !== "string" || !contentId || lineBreak.test(contentId)) {
    return yield* invalid(`${field}.contentId`, "An inline attachment needs a contentId without line breaks");
  }
  const inline: EmailAttachment = { filename, content: bytes, contentType, disposition, contentId };
  return inline;
});

/**
 * Validate a message and normalize it into an {@link EmailMessage}. Fails with
 * `InvalidEmailAddressError` (its message names the field) or `InvalidEmailMessageError`.
 * @category parsing
 */
const parse: (input: EmailMessageInput) => Result<EmailMessage, InvalidEmailAddressError | InvalidEmailMessageError> =
  /* @__PURE__ */ Result.fn(function* parse(input: EmailMessageInput) {
    const from = yield* address("from", input.from);
    const to = yield* list("to", input.to);
    const cc = yield* list("cc", input.cc);
    const bcc = yield* list("bcc", input.bcc);
    if (to.length + cc.length + bcc.length === 0) return yield* invalid("to", "Needs at least one of to, cc or bcc");
    const replyTo = input.replyTo === undefined ? undefined : yield* address("replyTo", input.replyTo);

    if (typeof input.subject !== "string" || lineBreak.test(input.subject)) {
      return yield* invalid("subject", "Expected a string without line breaks");
    }
    const { text, html } = input;
    if (text !== undefined && typeof text !== "string") return yield* invalid("text", "Expected a string");
    if (html !== undefined && typeof html !== "string") return yield* invalid("html", "Expected a string");
    if (!text && !html) return yield* invalid("text", "Needs text, html or both");

    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(input.headers ?? {})) {
      const field = `headers.${name}`;
      if (!headerName.test(name)) return yield* invalid(field, "Invalid header name");
      if (reserved.has(name.toLowerCase())) return yield* invalid(field, "Set this through its own field");
      if (typeof value !== "string" || lineBreak.test(value)) return yield* invalid(field, "Expected a value without line breaks");
      headers[name] = value;
    }

    const attachments: EmailAttachment[] = [];
    for (const [i, item] of (input.attachments ?? []).entries()) attachments.push(yield* attachment(`attachments[${i}]`, item));

    const message: EmailMessage = {
      from,
      to,
      cc,
      bcc,
      ...(replyTo && { replyTo }),
      subject: input.subject,
      ...(text && { text }),
      ...(html && { html }),
      headers,
      attachments,
    };
    return message;
  });

/**
 * Validate outgoing messages.
 * @category construction
 */
export const EmailMessage = { parse };
