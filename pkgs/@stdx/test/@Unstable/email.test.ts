import { describe, it } from "vite-plus/test";
import assert from "node:assert/strict";
import type { EmailMessageBuilder, SendEmail } from "@cloudflare/workers-types";
import { Panic, Schedule, Temporal, isPanic } from "@d4ario0/stdx";
import {
  EmailAddress,
  EmailMessage,
  EmailRateLimitedError,
  EmailRejectedError,
  EmailClient,
  EmailUnavailableError,
  InvalidEmailAddressError,
  InvalidEmailMessageError,
  MemoryEmailAdapter,
  isTransientEmailError,
  type EmailAdapterOptions,
  type EmailClientArgs,
  type EmailMessage as EmailMessageType,
  type EmailMessageInput,
} from "@d4ario0/stdx/Unstable";
import { EmailAdapterWorkers } from "@d4ario0/stdx/Unstable/Runtime/Cloudflare";

const base: EmailMessageInput = {
  from: "hi@example.com",
  to: "ada@example.com",
  subject: "Hi",
  text: "Hello",
};

describe("EmailAddress", () => {
  it("parses bare, named, quoted and object forms", () => {
    assert.deepEqual(EmailAddress.parse(" ada@Example.COM ").getOrThrow(), { email: "ada@example.com" });
    assert.deepEqual(EmailAddress.parse("Ada Lovelace <ada@example.com>").getOrThrow(), {
      email: "ada@example.com",
      name: "Ada Lovelace",
    });
    assert.deepEqual(EmailAddress.parse('"Lovelace, \\"Ada\\"" <ada@example.com>').getOrThrow(), {
      email: "ada@example.com",
      name: 'Lovelace, "Ada"',
    });
    assert.deepEqual(EmailAddress.parse("<ada@example.com>").getOrThrow(), { email: "ada@example.com" });
    assert.deepEqual(EmailAddress.parse({ email: "ada@example.com", name: "" }).getOrThrow(), { email: "ada@example.com" });
    assert.deepEqual(EmailAddress.parse("jürgen@example.com").getOrThrow(), { email: "jürgen@example.com" });
  });

  it("rejects malformed addresses", () => {
    for (const input of [
      "",
      "ada",
      "@example.com",
      "ada@",
      "a..b@example.com",
      ".a@example.com",
      "a b@example.com",
      "ada@exa mple.com",
      "ada@example.com.",
      "ada@münchen.de",
      "Ada\r\nBcc: x@evil.com <ada@example.com>",
      "ada@example.com>",
      `${"a".repeat(65)}@example.com`,
    ]) {
      const result = EmailAddress.parse(input);
      assert.ok(!result.ok && result.error instanceof InvalidEmailAddressError, input);
    }
  });

  it("formats with quoting only when needed", () => {
    assert.equal(EmailAddress.format({ email: "a@example.com" }), "a@example.com");
    assert.equal(EmailAddress.format({ email: "a@example.com", name: "Ada" }), "Ada <a@example.com>");
    assert.equal(EmailAddress.format({ email: "a@example.com", name: 'Lovelace, "Ada"' }), '"Lovelace, \\"Ada\\"" <a@example.com>');
    const round = EmailAddress.parse(EmailAddress.format({ email: "a@example.com", name: 'Lovelace, "Ada"' }));
    assert.deepEqual(round.getOrThrow(), { email: "a@example.com", name: 'Lovelace, "Ada"' });
  });
});

describe("EmailMessage.parse", () => {
  const field = (input: EmailMessageInput) => {
    const result = EmailMessage.parse(input);
    assert.ok(!result.ok && result.error instanceof InvalidEmailMessageError);
    return result.error.field;
  };

  it("normalizes addresses, lists and attachments", () => {
    const buffer = new Uint8Array([1, 2]).buffer;
    const message = EmailMessage.parse({
      ...base,
      to: ["Ada <ada@example.com>", "Bob <bob@example.com>"],
      bcc: "audit@example.com",
      attachments: [
        {
          filename: "a.bin",
          content: buffer,
          contentType: "application/octet-stream",
        },
      ],
    }).getOrThrow();
    assert.deepEqual(message.to, [
      { email: "ada@example.com", name: "Ada" },
      { email: "bob@example.com", name: "Bob" },
    ]);
    assert.deepEqual(message.cc, []);
    assert.deepEqual(message.bcc, [{ email: "audit@example.com" }]);
    assert.deepEqual(message.attachments[0], {
      filename: "a.bin",
      content: new Uint8Array([1, 2]),
      contentType: "application/octet-stream",
      disposition: "attachment",
    });
    assert.ok(!("replyTo" in message) && !("html" in message));
  });

  it("names the field of a bad address", () => {
    const result = EmailMessage.parse({ ...base, to: ["ada@example.com", "nope"] });
    assert.ok(!result.ok && result.error instanceof InvalidEmailAddressError);
    assert.match(result.error.message, /^to\[1\]: /);
  });

  it("requires a recipient and a body", () => {
    assert.equal(field({ ...base, to: [] }), "to");
    assert.equal(field({ ...base, text: "" }), "text");
  });

  it("rejects header injection and reserved headers", () => {
    assert.equal(field({ ...base, subject: "Hi\r\nBcc: x@evil.com" }), "subject");
    assert.equal(field({ ...base, headers: { "X-Id": "1\nBcc: x@evil.com" } }), "headers.X-Id");
    assert.equal(field({ ...base, headers: { "Bad Name": "1" } }), "headers.Bad Name");
    assert.equal(field({ ...base, headers: { BCC: "x@evil.com" } }), "headers.BCC");
    assert.deepEqual(EmailMessage.parse({ ...base, headers: { "X-Id": "1" } }).getOrThrow().headers, { "X-Id": "1" });
  });

  it("checks attachments", () => {
    const pdf = {
      filename: "a.pdf",
      content: new Uint8Array([1]),
      contentType: "application/pdf",
    };
    assert.equal(field({ ...base, attachments: [{ ...pdf, contentType: "pdf" }] }), "attachments[0].contentType");
    assert.equal(field({ ...base, attachments: [{ ...pdf, filename: "" }] }), "attachments[0].filename");
    assert.equal(field({ ...base, attachments: [{ ...pdf, disposition: "inline" }] }), "attachments[0].contentId");
    const inline = EmailMessage.parse({ ...base, attachments: [{ ...pdf, disposition: "inline", contentId: "logo" }] });
    assert.equal(inline.getOrThrow().attachments[0]?.disposition, "inline");
  });
});

describe("EmailClient", () => {
  it("applies defaults and records through MemoryEmailAdapter", async () => {
    const outbox = MemoryEmailAdapter();
    const mail = EmailClient.make("Mail", outbox, { from: "Tickets <tickets@example.com>", replyTo: "help@example.com" });
    const receipt = (await mail.send({ to: "ada@example.com", subject: "Hi", text: "Hello" })).getOrThrow();
    assert.equal(receipt.messageId, "memory-1");
    assert.deepEqual(outbox.sent[0]?.from, { email: "tickets@example.com", name: "Tickets" });
    assert.deepEqual(outbox.sent[0]?.replyTo, { email: "help@example.com" });
    (await mail.send({ from: "other@example.com", to: "ada@example.com", subject: "Hi", text: "Hello" })).getOrThrow();
    assert.deepEqual(outbox.sent[1]?.from, { email: "other@example.com" });
    outbox.clear();
    assert.equal(outbox.sent.length, 0);
  });

  it("never calls the adapter for an invalid message", async () => {
    const outbox = MemoryEmailAdapter();
    const result = await EmailClient.make("Mail", outbox).send({ ...base, subject: "a\nb" });
    assert.ok(!result.ok && result.error instanceof InvalidEmailMessageError);
    assert.equal(outbox.sent.length, 0);
  });

  it("passes classified errors through and wraps the rest", async () => {
    const thrown: unknown[] = [new EmailRejectedError({ message: "no" }), new TypeError("bad"), "text"];
    const mail = EmailClient.make("Mail", MemoryEmailAdapter({ fail: (_, i) => thrown[i] }));
    const errors: unknown[] = [];
    for (const _ of thrown) {
      const result = await mail.send(base);
      errors.push(result.ok ? undefined : result.error);
    }
    assert.ok(errors[0] instanceof EmailRejectedError);
    assert.ok(errors[1] instanceof TypeError);
    assert.ok(errors[2] instanceof Error && errors[2].message === "text");
  });

  it("retries transient failures with Schedule", async () => {
    const outbox = MemoryEmailAdapter({
      fail: (_, i) => (i < 2 ? new EmailUnavailableError({ message: "down" }) : undefined),
    });
    const mail = EmailClient.make("Mail", outbox);
    const policy = Schedule.whileError(Schedule.fixed(0, { retries: 3 }), isTransientEmailError);
    (await Schedule.retry(policy, () => mail.send(base))).getOrThrow();
    assert.equal(outbox.sent.length, 1);
  });
});

describe("EmailAdapterWorkers", () => {
  const binding = (fail?: unknown) => {
    const calls: EmailMessageBuilder[] = [];
    const send = async (builder: EmailMessageBuilder) => {
      calls.push(builder);
      if (fail !== undefined) throw fail;
      return { messageId: "cf-1" };
    };
    return { calls, binding: { send } as unknown as SendEmail };
  };

  it("maps the message to the structured builder", async () => {
    const { calls, binding: b } = binding();
    const mail = EmailClient.make("Mail", EmailAdapterWorkers(b));
    const receipt = await mail.send({
      from: "Tickets <tickets@example.com>",
      to: ["ada@example.com", "Bob <bob@example.com>"],
      replyTo: "help@example.com",
      subject: "Hi",
      html: "<p>Hello</p>",
      headers: { "X-Id": "1" },
      attachments: [
        {
          filename: "logo.png",
          content: new Uint8Array([1]),
          contentType: "image/png",
          disposition: "inline",
          contentId: "logo",
        },
      ],
    });
    assert.equal(receipt.getOrThrow().messageId, "cf-1");
    assert.deepEqual(calls[0], {
      from: { email: "tickets@example.com", name: "Tickets" },
      subject: "Hi",
      to: ["ada@example.com", { email: "bob@example.com", name: "Bob" }],
      replyTo: "help@example.com",
      html: "<p>Hello</p>",
      headers: { "X-Id": "1" },
      attachments: [
        {
          filename: "logo.png",
          type: "image/png",
          content: new Uint8Array([1]),
          disposition: "inline",
          contentId: "logo",
        },
      ],
    });
  });

  it("classifies service error codes", async () => {
    const coded = (code: string) => Object.assign(new Error(code), { code });
    const cases: [unknown, Function][] = [
      [coded("E_RATE_LIMIT_EXCEEDED"), EmailRateLimitedError],
      [coded("E_DAILY_LIMIT_EXCEEDED"), EmailRateLimitedError],
      [coded("E_INTERNAL_SERVER_ERROR"), EmailUnavailableError],
      [coded("E_EMAIL_SENDING_NOT_READY"), EmailUnavailableError],
      [coded("E_SENDER_NOT_VERIFIED"), EmailRejectedError],
      [new TypeError("malformed"), TypeError],
    ];
    for (const [thrown, kind] of cases) {
      const result = await EmailClient.make("Mail", EmailAdapterWorkers(binding(thrown).binding)).send(base);
      assert.ok(!result.ok && result.error instanceof kind, String(thrown));
      if ("code" in (thrown as object)) assert.equal((result.error as EmailRejectedError).code, (thrown as { code: string }).code);
    }
  });
});

describe("EmailClient capabilities", () => {
  const recorder = () => {
    const calls: EmailAdapterOptions[] = [];
    const args = {
      send: async (_message: EmailMessageType, options: EmailAdapterOptions) => {
        calls.push(options);
        return { messageId: "x" };
      },
    } satisfies EmailClientArgs;
    return { calls, args };
  };

  it("passes the signal through and drops idempotency keys the adapter cannot honor", async () => {
    const { calls, args } = recorder();
    const signal = new AbortController().signal;
    const mail = EmailClient.make("Mail", args);
    // @ts-expect-error no idempotencyKeys capability
    (await mail.send(base, { signal, idempotencyKey: "k" })).getOrThrow();
    assert.deepEqual(calls[0], { signal });
  });

  it("validates and forwards idempotency keys when declared", async () => {
    const { calls, args } = recorder();
    const mail = EmailClient.make("Mail", { ...args, idempotencyKeys: true });
    (await mail.send(base, { idempotencyKey: "k" })).getOrThrow();
    assert.deepEqual(calls[0], { idempotencyKey: "k" });
    const bad = await mail.send(base, { idempotencyKey: "a\nb" });
    assert.ok(!bad.ok && bad.error instanceof InvalidEmailMessageError && bad.error.field === "idempotencyKey");
    assert.equal(calls.length, 1);
  });

  it("deduplicates by idempotency key in MemoryEmailAdapter", async () => {
    const outbox = MemoryEmailAdapter();
    const mail = EmailClient.make("Mail", outbox);
    const first = (await mail.send(base, { idempotencyKey: "k" })).getOrThrow();
    const again = (await mail.send({ ...base, subject: "Other" }, { idempotencyKey: "k" })).getOrThrow();
    assert.deepEqual(again, first);
    assert.equal(outbox.sent.length, 1);
  });

  it("validates a whole batch before the adapter runs", async () => {
    const outbox = MemoryEmailAdapter();
    const mail = EmailClient.make("Mail", outbox, { from: "hi@example.com" });
    const bad = await mail.sendBatch([
      { to: "a@example.com", subject: "1", text: "x" },
      { to: "b@example.com", subject: "2\n", text: "x" },
    ]);
    assert.ok(!bad.ok && bad.error instanceof InvalidEmailMessageError && bad.error.field === "messages[1].subject");
    const badAddress = await mail.sendBatch([{ to: "nope", subject: "1", text: "x" }]);
    assert.ok(!badAddress.ok && badAddress.error instanceof InvalidEmailAddressError);
    assert.match(badAddress.error.message, /^messages\[0\]\.to\[0\]: /);
    assert.equal(outbox.sent.length, 0);
    assert.deepEqual((await mail.sendBatch([])).getOrThrow(), []);
    const receipts = (
      await mail.sendBatch([
        { to: "a@example.com", subject: "1", text: "x" },
        { to: "b@example.com", subject: "2", text: "x" },
      ])
    ).getOrThrow();
    assert.deepEqual(receipts.map(r => r.messageId), ["memory-1", "memory-2"]);
    assert.equal(outbox.sent.length, 2);
  });

  it("records nothing from a batch when one message fails", async () => {
    const outbox = MemoryEmailAdapter({ fail: (m) => (m.subject === "2" ? new EmailRejectedError({ message: "no" }) : undefined) });
    const mail = EmailClient.make("Mail", outbox, { from: "hi@example.com" });
    const result = await mail.sendBatch([
      { to: "a@example.com", subject: "1", text: "x" },
      { to: "b@example.com", subject: "2", text: "x" },
    ]);
    assert.ok(!result.ok && result.error instanceof EmailRejectedError);
    assert.equal(outbox.sent.length, 0);
  });

  it("fails when a batch adapter returns the wrong number of receipts", async () => {
    const mail = EmailClient.make("Mail", {
      send: async () => ({ messageId: "x" }),
      sendBatch: async () => [],
    });
    const result = await mail.sendBatch([base]);
    assert.ok(!result.ok && result.error instanceof Error && /0 receipts for 1/.test(result.error.message));
  });

  it("schedules and cancels", async () => {
    const outbox = MemoryEmailAdapter();
    const mail = EmailClient.make("Mail", outbox);
    const at = Temporal.Instant.from("2030-01-01T09:00:00Z");
    const { messageId } = (await mail.schedule(base, at)).getOrThrow();
    assert.equal(outbox.scheduled[0]?.at.toString(), "2030-01-01T09:00:00Z");
    assert.equal(outbox.sent.length, 0);
    (await mail.cancel(messageId)).getOrThrow();
    assert.equal(outbox.scheduled.length, 0);
    const again = await mail.cancel(messageId);
    assert.ok(!again.ok && again.error instanceof EmailRejectedError);
  });

  it("lets panics from the adapter propagate", async () => {
    const mail = EmailClient.make("Mail", {
      send: async () => {
        throw new Panic("broken adapter", undefined);
      },
    });
    await assert.rejects(() => mail.send(base), isPanic);
  });
});
