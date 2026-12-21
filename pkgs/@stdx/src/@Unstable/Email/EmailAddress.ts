/**
 * Parse and format mailbox addresses: `ada@example.com`, `Ada Lovelace <ada@example.com>` or
 * `{ email, name }`. Parsing trims, lowercases the domain and keeps the local part as written.
 *
 * This is the subset providers accept, not all of RFC 5322: a dot-atom local part (non-ASCII
 * allowed, for SMTPUTF8), an ASCII domain checked by `Host.parseDomain` (convert IDNs to punycode
 * first), no quoted local parts, comments, groups or domain literals. Display names may be quoted
 * (`"Lovelace, Ada" <ada@example.com>`) and may not contain control characters.
 *
 * @example
 * ```ts
 * import { EmailAddress } from "@d4ario0/stdx/Unstable";
 *
 * const ada = EmailAddress.parse("Ada Lovelace <ada@Example.COM>"); // Ok({ email: "ada@example.com", name: "Ada Lovelace" })
 * ada.map(EmailAddress.format); // Ok("Ada Lovelace <ada@example.com>")
 * EmailAddress.format({ email: "ada@example.com", name: "Lovelace, Ada" }); // "\"Lovelace, Ada\" <ada@example.com>"
 * ```
 * @module
 */
import { Result } from "../../Result.ts";
import { parseDomain } from "../../Net/Host.ts";
import { InvalidEmailAddressError } from "./EmailError.ts";

/**
 * A parsed mailbox. `name` is absent when the input had none or an empty one.
 * @category types
 */
export interface EmailAddress {
  readonly email: string;
  readonly name?: string;
}

// RFC 5322 atext plus any non-ASCII character (RFC 6532).
const atom = "[A-Za-z0-9!#$%&'*+/=?^_`{|}~\\-\\u0080-\\uFFFF]+";
const localPart = new RegExp(`^${atom}(?:\\.${atom})*$`, "u");
// Display names: everything but control characters (CR and LF included).
const control = /[\u0000-\u001f\u007f]/;
// Characters that force a quoted display name (RFC 5322 specials).
const special = /[()<>[\]:;@\\,."]/;
const angle = /^(.*?)\s*<([^<>]*)>$/s;

const bad = (input: string, message: string) => Result.error(new InvalidEmailAddressError({ input, message }));

const parseName = (raw: string): string | undefined => {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(.)/g, "$1");
  }
  return trimmed;
};

const parseMailbox = (input: string, email: string, name: string | undefined) => {
  if (name !== undefined && control.test(name)) return bad(input, "Display name contains a control character");
  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1) return bad(input, "Expected local@domain");
  const local = email.slice(0, at);
  if (local.length > 64 || !localPart.test(local)) return bad(input, `Invalid local part "${local}"`);
  const domain = email.slice(at + 1);
  if (domain.endsWith(".")) return bad(input, "Domain must not end with a dot");
  const host = parseDomain(domain);
  if (!host.ok) return bad(input, `Invalid domain "${domain}": ${host.error.message}`);
  const normalized = `${local}@${host.value}`;
  if (normalized.length > 254) return bad(input, "Address is longer than 254 characters");
  return Result.ok<EmailAddress>(name ? { email: normalized, name } : { email: normalized });
};

/**
 * Parse one address. Fails with {@link InvalidEmailAddressError}.
 * @category parsing
 */
const parse: (input: string | EmailAddress) => Result<EmailAddress, InvalidEmailAddressError> =
  /* @__PURE__ */ Result.fn(function* parse(input: string | EmailAddress) {
    if (typeof input === "object" && input !== null) {
      if (typeof input.email !== "string") return yield* bad(String(input.email), "Expected a string email");
      return yield* parseMailbox(input.email, input.email.trim(), input.name?.trim());
    }
    if (typeof input !== "string") return yield* bad(String(input), "Expected a string");
    const text = input.trim();
    const named = angle.exec(text);
    if (!named) return yield* parseMailbox(input, text, undefined);
    return yield* parseMailbox(input, named[2]!.trim(), parseName(named[1]!));
  });

/**
 * Format an address for a header or an HTTP provider field: `email` alone, or
 * `Name <email>` with the name quoted when it holds RFC 5322 specials.
 * @category formatting
 */
const format = (address: EmailAddress): string => {
  if (!address.name) return address.email;
  const name = special.test(address.name) ? `"${address.name.replace(/(["\\])/g, "\\$1")}"` : address.name;
  return `${name} <${address.email}>`;
};

/**
 * Parse and format mailbox addresses.
 * @category construction
 */
export const EmailAddress = { parse, format };
