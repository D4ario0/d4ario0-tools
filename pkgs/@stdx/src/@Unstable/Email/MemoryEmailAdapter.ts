/**
 * In-process adapter for {@link EmailClient.make} that records messages instead of sending them,
 * for tests and local development. It provides every capability, so the client has `sendBatch`,
 * `schedule`, `cancel` and the `idempotencyKey` option. `sent` holds every accepted message in
 * order, `scheduled` the scheduled ones until cancelled (they are never delivered). `fail` makes
 * chosen messages throw, to exercise retries and error handling.
 *
 * @example
 * ```ts
 * import { EmailClient, EmailUnavailableError, MemoryEmailAdapter } from "@d4ario0/stdx/Unstable";
 *
 * const outbox = MemoryEmailAdapter({
 *   fail: (_message, attempt) => (attempt === 0 ? new EmailUnavailableError({ message: "down" }) : undefined),
 * });
 * const mail = EmailClient.make("Mail", outbox, { from: "hi@example.com" });
 * const message = {
 *   to: "ada@example.com",
 *   subject: "Hi",
 *   text: "Hello",
 * };
 * await mail.send(message, { idempotencyKey: "hi:ada" }); // Err(EmailUnavailableError)
 * await mail.send(message, { idempotencyKey: "hi:ada" }); // Ok({ messageId: "memory-1" })
 * await mail.send(message, { idempotencyKey: "hi:ada" }); // Ok({ messageId: "memory-1" }), not sent again
 * outbox.sent.length; // 1
 * ```
 * @module
 */
import type { Temporal } from "../../Temporal.ts";
import { EmailRejectedError } from "./EmailError.ts";
import type { EmailClientArgs, EmailReceipt } from "./EmailClient.ts";
import type { EmailMessage } from "./EmailMessage.ts";

/**
 * Options for {@link MemoryEmailAdapter}.
 * @category configuration
 */
export interface MemoryEmailAdapterOptions {
  /**
   * Return a value to throw it instead of accepting the message. `attempt` counts every message
   * handed to `send`, `sendBatch` or `schedule`, starting at 0. A batch with one failing message
   * records none of them.
   */
  readonly fail?: (message: EmailMessage, attempt: number) => unknown;
}

/**
 * A message waiting in {@link MemoryEmailAdapter.scheduled}.
 * @category types
 */
export interface MemoryScheduledEmail extends EmailReceipt {
  readonly message: EmailMessage;
  readonly at: Temporal.Instant;
}

/**
 * The adapter callbacks plus what they recorded.
 * @category types
 */
export interface MemoryEmailAdapter extends Required<EmailClientArgs> {
  /** Accepted messages, oldest first. */
  readonly sent: readonly EmailMessage[];
  /** Scheduled messages not yet cancelled, oldest first. */
  readonly scheduled: readonly MemoryScheduledEmail[];
  /** Forget recorded messages and idempotency keys. */
  clear(): void;
}

/**
 * Create a recording adapter. Message ids are `memory-1`, `memory-2`, ... per adapter. A repeated
 * `idempotencyKey` returns the first call's result without recording anything, whatever the
 * message; a failed call stores nothing under its key.
 * @category construction
 */
export function MemoryEmailAdapter(options: MemoryEmailAdapterOptions = {}): MemoryEmailAdapter {
  const sent: EmailMessage[] = [];
  const scheduled: MemoryScheduledEmail[] = [];
  const results = new Map<string, unknown>();
  let attempts = 0;
  let ids = 0;

  const accept = (messages: readonly EmailMessage[]) => {
    for (const message of messages) {
      const failure = options.fail?.(message, attempts++);
      if (failure !== undefined) throw failure;
    }
  };
  const receipt = (): EmailReceipt => ({ messageId: `memory-${++ids}` });
  const once = <R>(key: string | undefined, run: () => R): R => {
    if (key !== undefined && results.has(key)) return results.get(key) as R;
    const result = run();
    if (key !== undefined) results.set(key, result);
    return result;
  };

  return {
    sent,
    scheduled,
    idempotencyKeys: true,
    clear: () => {
      sent.splice(0);
      scheduled.splice(0);
      results.clear();
    },
    send: async (message, { idempotencyKey }) =>
      once(idempotencyKey, () => {
        accept([message]);
        sent.push(message);
        return receipt();
      }),
    sendBatch: async (messages, { idempotencyKey }) =>
      once(idempotencyKey, () => {
        accept(messages);
        sent.push(...messages);
        return messages.map(receipt);
      }),
    schedule: async (message, at, { idempotencyKey }) =>
      once(idempotencyKey, () => {
        accept([message]);
        const accepted = receipt();
        scheduled.push({ ...accepted, message, at });
        return accepted;
      }),
    cancel: async messageId => {
      const index = scheduled.findIndex(s => s.messageId === messageId);
      if (index === -1) throw new EmailRejectedError({ message: `No scheduled message ${messageId}` });
      scheduled.splice(index, 1);
    },
  };
}
