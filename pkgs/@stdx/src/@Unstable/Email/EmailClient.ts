/**
 * Send email over callbacks an adapter injects (Cloudflare Email Service, an HTTP provider, SMTP).
 * Build a client with {@link EmailClient.make}; every operation validates its messages with
 * `EmailMessage.parse`, hands the adapter the normalized result and returns a `Result`.
 *
 * `send` is the only required callback. `sendBatch`, `schedule` and `cancel` exist on the client
 * only when the adapter provides them, and `send` accepts an `idempotencyKey` only when the adapter
 * declares `idempotencyKeys: true`, so a client never offers what its provider cannot do.
 * Adapters classify provider failures by throwing `EmailRejectedError`, `EmailRateLimitedError`
 * or `EmailUnavailableError`; anything else they throw arrives as a plain `Error`.
 * {@link MemoryEmailAdapter} is the in-process reference adapter and provides every capability.
 *
 * Retries, rate limits and logging compose around the client (`Schedule.retry` with
 * `isTransientEmailError`, `RateLimiter`); the client does none of them.
 *
 * @example
 * ```ts
 * // A Worker with `"send_email": [{ "name": "EMAIL" }]` in its Wrangler config.
 * import type { SendEmail } from "@cloudflare/workers-types";
 * import { EmailClient, InvalidEmailAddressError, isTransientEmailError } from "@d4ario0/stdx/Unstable";
 * import { EmailAdapterWorkers } from "@d4ario0/stdx/Unstable/Runtime/Cloudflare";
 *
 * export default {
 *   async fetch(request: Request, env: { EMAIL: SendEmail }) {
 *     const mail = EmailClient.make("Transactional", EmailAdapterWorkers(env.EMAIL), {
 *       from: "Tickets <tickets@example.com>",
 *     });
 *     const { email } = (await request.json()) as { email: string };
 *     const sent = await mail.send({
 *       to: email,
 *       subject: "Your ticket",
 *       text: "See you there.",
 *       html: "<p>See you there.</p>",
 *     });
 *     if (sent.ok) return Response.json({ messageId: sent.value.messageId });
 *     if (sent.error instanceof InvalidEmailAddressError) return Response.json({ error: sent.error.message }, { status: 400 });
 *     // Rate limits and outages: let the caller retry. Anything else is a bug or a refused message.
 *     return new Response(sent.error.message, { status: isTransientEmailError(sent.error) ? 503 : 502 });
 *   },
 * };
 * ```
 * @module
 */
import type { Temporal } from "../../Temporal.ts";
import { Result, type AsyncResult } from "../../Result.ts";
import { isPanic } from "../../Data/TaggedErrors.ts";
import type { EmailAddress } from "./EmailAddress.ts";
import {
  EmailRateLimitedError,
  EmailRejectedError,
  EmailUnavailableError,
  InvalidEmailAddressError,
  InvalidEmailMessageError,
  type EmailSendError,
} from "./EmailError.ts";
import { EmailMessage, type EmailMessageInput } from "./EmailMessage.ts";

type NativeError = Error;
type InvalidInput = InvalidEmailAddressError | InvalidEmailMessageError;

/**
 * What the provider returned for an accepted message.
 * @category types
 */
export interface EmailReceipt {
  /** The provider's id for the message, for logs, delivery lookups and `cancel`. */
  readonly messageId: string;
}

/**
 * What an adapter callback receives besides the message. `signal` is the caller's, passed through
 * as is. `idempotencyKey` is set only when the adapter declares `idempotencyKeys: true` and the
 * caller gave one.
 * @category configuration
 */
export interface EmailAdapterOptions {
  readonly signal?: AbortSignal;
  readonly idempotencyKey?: string;
}

/** Send one message; resolve once the provider accepted it. */
type SendFn = (message: EmailMessage, options: EmailAdapterOptions) => Promise<EmailReceipt>;
/** Send every message or none, in one request when the provider can. Resolve one receipt per message, in order. */
type SendBatchFn = (messages: readonly EmailMessage[], options: EmailAdapterOptions) => Promise<readonly EmailReceipt[]>;
/** Hand the provider a message to deliver at `at`. The receipt's id is what `cancel` takes. */
type ScheduleFn = (message: EmailMessage, at: Temporal.Instant, options: EmailAdapterOptions) => Promise<EmailReceipt>;
/** Stop a scheduled message. Throw `EmailRejectedError` when it is unknown or already sent. */
type CancelFn = (messageId: string, options: EmailAdapterOptions) => Promise<void>;

/**
 * Callbacks an adapter provides. `send` is required; `sendBatch`, `schedule` and `cancel` are
 * optional, and {@link EmailClient.make} removes the matching methods from the client type when
 * they are omitted. Set `idempotencyKeys: true` only when the provider deduplicates by key, so
 * a retried call with the same key never sends twice.
 *
 * Callbacks throw `EmailRejectedError`, `EmailRateLimitedError` or `EmailUnavailableError` to
 * classify a failure. Build an adapter with `satisfies EmailClientArgs`, not a type annotation:
 * the annotation widens away the optional callbacks and the client loses their methods.
 *
 * @example
 * ```ts
 * // A send-only adapter over the Resend SDK (`resend` on npm).
 * import { Resend } from "resend";
 * import {
 *   EmailAddress,
 *   EmailClient,
 *   EmailRateLimitedError,
 *   EmailRejectedError,
 *   type EmailClientArgs,
 * } from "@d4ario0/stdx/Unstable";
 *
 * const ResendAdapter = (resend: Resend) =>
 *   ({
 *     send: async message => {
 *       const { data, error } = await resend.emails.send({
 *         from: EmailAddress.format(message.from),
 *         to: message.to.map(EmailAddress.format),
 *         subject: message.subject,
 *         // EmailMessage.parse guarantees text, html or both.
 *         ...(message.html === undefined ? { text: message.text ?? "" } : { html: message.html, text: message.text }),
 *       });
 *       if (!error) return { messageId: data.id };
 *       const fields = { message: error.message, code: error.name };
 *       throw error.statusCode === 429 ? new EmailRateLimitedError(fields) : new EmailRejectedError(fields);
 *     },
 *   }) satisfies EmailClientArgs;
 *
 * const mail = EmailClient.make("Mail", ResendAdapter(new Resend("re_123")), { from: "Acme <hi@acme.example>" });
 * await mail.send({
 *   to: "ada@example.com",
 *   subject: "Welcome",
 *   text: "Hi Ada",
 * });
 * ```
 *
 * @category configuration
 */
export type EmailClientArgs = {
  send: SendFn;
  sendBatch?: SendBatchFn;
  schedule?: ScheduleFn;
  cancel?: CancelFn;
  /** `true` when the provider deduplicates calls by `idempotencyKey`. */
  idempotencyKeys?: true;
};

/**
 * Values applied to every message that omits them.
 * @category configuration
 */
export interface EmailClientDefaults {
  readonly from?: string | EmailAddress;
  readonly replyTo?: string | EmailAddress;
}

/**
 * The message the client accepts: `from` turns optional when the client has a default one.
 * @category types
 */
export type EmailSendInput<D extends EmailClientDefaults = {}> = D extends { from: string | EmailAddress }
  ? Omit<EmailMessageInput, "from"> & { readonly from?: string | EmailAddress }
  : EmailMessageInput;

/**
 * Options every client operation accepts. `signal` reaches the adapter unchanged.
 * @category types
 */
export interface EmailSendOptions {
  readonly signal?: AbortSignal;
}

/**
 * Options of a client whose adapter declares `idempotencyKeys: true`. Calls repeated with the same
 * key are deduplicated by the provider, so a retry after a timeout cannot send twice. The key's
 * lifetime is the provider's (24 hours on Resend).
 * @category types
 */
export interface EmailIdempotentSendOptions extends EmailSendOptions {
  readonly idempotencyKey?: string;
}

type Options<A extends EmailClientArgs> = A extends { idempotencyKeys: true } ? EmailIdempotentSendOptions : EmailSendOptions;
type Failure = EmailSendError | NativeError;

type Core<Tag extends string, A extends EmailClientArgs, D extends EmailClientDefaults> = {
  readonly _tag: Tag;
  /** Validate and send one message. */
  send(message: EmailSendInput<D>, options?: Options<A>): AsyncResult<EmailReceipt, InvalidInput | Failure>;
};

/**
 * The client returned by {@link EmailClient.make}, typed by its tag, the adapter args and the defaults.
 * @category types
 */
export type EmailClient<
  Tag extends string = string,
  A extends EmailClientArgs = EmailClientArgs,
  D extends EmailClientDefaults = {},
> = Core<Tag, A, D> &
  (A extends { sendBatch: SendBatchFn }
    ? {
        /**
         * Validate every message, then send them all or none. An invalid message fails the whole
         * call before the adapter runs; its error names it as `messages[i]`. An empty list
         * succeeds without calling the adapter.
         */
        sendBatch(
          messages: readonly EmailSendInput<D>[],
          options?: Options<A>,
        ): AsyncResult<readonly EmailReceipt[], InvalidInput | Failure>;
      }
    : {}) &
  (A extends { schedule: ScheduleFn }
    ? {
        /** Validate a message and have the provider deliver it at `at`. */
        schedule(
          message: EmailSendInput<D>,
          at: Temporal.Instant,
          options?: Options<A>,
        ): AsyncResult<EmailReceipt, InvalidInput | Failure>;
      }
    : {}) &
  (A extends { cancel: CancelFn }
    ? {
        /** Stop a scheduled message by the `messageId` of its receipt. */
        cancel(messageId: string, options?: EmailSendOptions): AsyncResult<void, Failure>;
      }
    : {});

const lineBreak = /[\r\n\0]/;

// Panics are defects and keep propagating; classified errors pass through; the rest become Errors.
const classified = (cause: unknown): Failure => {
  if (isPanic(cause)) throw cause;
  if (cause instanceof EmailRejectedError || cause instanceof EmailRateLimitedError || cause instanceof EmailUnavailableError) {
    return cause;
  }
  return cause instanceof Error ? cause : new Error(String(cause), { cause });
};

const prefixed = (prefix: string, error: InvalidInput): InvalidInput =>
  error instanceof InvalidEmailAddressError
    ? new InvalidEmailAddressError({ input: error.input, message: `${prefix}.${error.message}` })
    : new InvalidEmailMessageError({ field: `${prefix}.${error.field}`, message: error.message });

/**
 * Build a client from a tag, adapter callbacks and optional defaults. The tag becomes `_tag`, so
 * distinct clients have distinct types. An invalid message never reaches the adapter.
 *
 * @example
 * ```ts
 * import type { SendEmail } from "@cloudflare/workers-types";
 * import { EmailClient } from "@d4ario0/stdx/Unstable";
 * import { EmailAdapterWorkers } from "@d4ario0/stdx/Unstable/Runtime/Cloudflare";
 *
 * declare const env: { EMAIL: SendEmail };
 *
 * // The binding only sends: this client has no sendBatch, schedule or cancel, and no
 * // idempotencyKey option. Without defaults every message names its sender.
 * const mail = EmailClient.make("Mail", EmailAdapterWorkers(env.EMAIL));
 * await mail.send({
 *   from: "Billing <billing@example.com>",
 *   to: ["ada@example.com", "Bob <bob@example.com>"],
 *   subject: "Invoice 1042",
 *   text: "Attached.",
 *   attachments: [
 *     {
 *       filename: "invoice-1042.pdf",
 *       content: new Uint8Array([37, 80, 68, 70]),
 *       contentType: "application/pdf",
 *     },
 *   ],
 * });
 * ```
 *
 * @category construction
 */
export const EmailClient = {
  make<const Tag extends string, const A extends EmailClientArgs, const D extends EmailClientDefaults = {}>(
    tag: Tag,
    args: A,
    defaults?: D,
  ): EmailClient<Tag, A, D> {
    const parse = (input: EmailSendInput<D>) => {
      const replyTo = input.replyTo ?? defaults?.replyTo;
      return EmailMessage.parse({
        ...input,
        from: (input.from ?? defaults?.from) as string | EmailAddress,
        ...(replyTo !== undefined && { replyTo }),
      });
    };

    const adapterOptions = (options: EmailIdempotentSendOptions = {}): Result<EmailAdapterOptions, InvalidEmailMessageError> => {
      const { signal, idempotencyKey } = options;
      if (idempotencyKey !== undefined && args.idempotencyKeys === true) {
        if (typeof idempotencyKey !== "string" || !idempotencyKey || lineBreak.test(idempotencyKey)) {
          return Result.error(
            new InvalidEmailMessageError({ field: "idempotencyKey", message: "Expected a non-empty key without line breaks" }),
          );
        }
        return Result.ok({ ...(signal && { signal }), idempotencyKey });
      }
      return Result.ok(signal ? { signal } : {});
    };

    const one = <R>(
      input: EmailSendInput<D>,
      options: EmailIdempotentSendOptions | undefined,
      call: (message: EmailMessage, options: EmailAdapterOptions) => Promise<R>,
    ) =>
      Result.try(async () => {
        const opts = adapterOptions(options);
        if (!opts.ok) return opts;
        const message = parse(input);
        if (!message.ok) return message;
        return Result.ok(await call(message.value, opts.value));
      }, classified);

    const client: Record<string, unknown> = {
      _tag: tag,
      send: (input: EmailSendInput<D>, options?: EmailIdempotentSendOptions) => one(input, options, args.send),
    };

    if (args.sendBatch) {
      const sendBatch = args.sendBatch;
      client.sendBatch = (inputs: readonly EmailSendInput<D>[], options?: EmailIdempotentSendOptions) =>
        Result.try(async () => {
          const opts = adapterOptions(options);
          if (!opts.ok) return opts;
          const messages: EmailMessage[] = [];
          for (const [i, input] of inputs.entries()) {
            const message = parse(input);
            if (!message.ok) return Result.error(prefixed(`messages[${i}]`, message.error));
            messages.push(message.value);
          }
          if (messages.length === 0) return Result.ok<readonly EmailReceipt[]>([]);
          const receipts = await sendBatch(messages, opts.value);
          if (receipts.length !== messages.length) {
            throw new Error(`sendBatch adapter returned ${receipts.length} receipts for ${messages.length} messages`);
          }
          return Result.ok(receipts);
        }, classified);
    }

    if (args.schedule) {
      const schedule = args.schedule;
      client.schedule = (input: EmailSendInput<D>, at: Temporal.Instant, options?: EmailIdempotentSendOptions) =>
        one(input, options, (message, opts) => schedule(message, at, opts));
    }

    if (args.cancel) {
      const cancel = args.cancel;
      client.cancel = (messageId: string, options?: EmailSendOptions) =>
        Result.try(() => cancel(messageId, options?.signal ? { signal: options.signal } : {}), classified);
    }

    return client as EmailClient<Tag, A, D>;
  },
};
