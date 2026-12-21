/**
 * Read and write PEM text (RFC 7468): base64 DER between `-----BEGIN LABEL-----` and
 * `-----END LABEL-----` lines. Text outside the blocks, such as OpenSSL's certificate summaries,
 * is ignored. Blocks with RFC 1421 headers, which OpenSSL uses for its old encrypted key format,
 * are rejected. Use encrypted PKCS#8 (`ENCRYPTED PRIVATE KEY`) instead.
 *
 * @example
 * ```ts
 * import { Pem } from "@d4ario0/pki";
 *
 * const text = Pem.encode("DATA", Uint8Array.of(1, 2, 3)).getOrThrow();
 * Pem.decode(text, "DATA"); // Ok(Uint8Array [1, 2, 3])
 * ```
 * @module
 */
import * as Str from "@d4ario0/stdx/Str";
import { Result } from "@d4ario0/stdx/Result";
import { TaggedError } from "@d4ario0/stdx/Data/TaggedErrors";
import * as Base64 from "@d4ario0/stdx/Encoding/Base64";

/**
 * The text is not valid PEM, or does not hold the expected block.
 * @category errors
 */
export class InvalidPem extends TaggedError("Pem.InvalidPem")<{
  message: string;
  /** 1-based line of the problem, when it is tied to one line. */
  line?: number;
}> {}

/** One decoded block. */
export interface Block {
  /** The label between `BEGIN` and the dashes, such as `CERTIFICATE` or `PRIVATE KEY`. */
  readonly label: string;
  /** The decoded DER bytes. */
  readonly bytes: Uint8Array<ArrayBuffer>;
}

// RFC 7468 section 3: printable ASCII except "-", with single hyphens or spaces between.
const labelPattern = /^[\x21-\x2c\x2e-\x7e](?:[- ]?[\x21-\x2c\x2e-\x7e])*$/;
const boundary = /^-----(BEGIN|END) (.*)-----$/;
const base64Line = /^[A-Za-z0-9+/=]*$/;
const maxInput = 16 * 1024 * 1024;

const invalid = (message: string, line?: number) => Result.error(new InvalidPem({ message, line }));

/**
 * Decode every PEM block in the text, in order.
 *
 * @param text - PEM text with LF or CRLF line endings, up to 16 Mi characters.
 * @returns The blocks, or an InvalidPem for an unterminated block, mismatched labels, headers or
 *   invalid base64. Text without any block gives an empty list.
 * @example
 * ```ts
 * function certificates(bundle: string) {
 *   return Pem.decodeAll(bundle).map(blocks => blocks.filter(b => b.label === "CERTIFICATE"));
 * }
 * ```
 * @category conversion
 */
export const decodeAll: (text: string) => Result<readonly Block[], InvalidPem> = /* @__PURE__ */ Result.fn(function* decodeAll(text: string) {
  if (text.length > maxInput) return yield* invalid("PEM text too large");
  const blocks: Block[] = [];
  let open: { label: string; line: number; body: string[] } | undefined;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const number = i + 1;
    const marker = boundary.exec(line);
    if (!open) {
      if (marker?.[1] === "BEGIN") {
        if (!labelPattern.test(marker[2])) return yield* invalid("Invalid PEM label", number);
        open = { label: marker[2], line: number, body: [] };
      } else if (marker) {
        return yield* invalid("END line without a BEGIN line", number);
      }
      continue;
    }
    if (marker?.[1] === "BEGIN") return yield* invalid("BEGIN line inside another block", number);
    if (marker) {
      if (marker[2] !== open.label) return yield* invalid(`Expected END ${open.label}`, number);
      const bytes = Base64.decode(open.body.join(""));
      if (!bytes.ok) return yield* invalid("Invalid base64 in PEM block", open.line);
      blocks.push({ label: open.label, bytes: bytes.value });
      open = undefined;
      continue;
    }
    if (line.includes(":")) return yield* invalid("PEM headers are not supported", number);
    const data = line.replace(/[ \t]/g, "");
    if (!base64Line.test(data)) return yield* invalid("Invalid character in PEM block", number);
    open.body.push(data);
  }
  if (open) return yield* invalid(`Missing END ${open.label}`, open.line);
  return blocks;
});

/**
 * Decode the single block with the given label. Blocks with other labels are ignored, so this
 * reads the certificate from a file that also holds its key.
 *
 * @param text - PEM text.
 * @param label - The expected label, such as `CERTIFICATE`.
 * @returns The DER bytes, or an InvalidPem when the text is invalid or holds zero or several
 *   blocks with that label. Use {@link decodeAll} for bundles.
 * @example
 * ```ts
 * const text = Pem.encode("DATA", Uint8Array.of(42)).getOrThrow();
 * Pem.decode(text, "OTHER"); // Err(InvalidPem)
 * ```
 * @category conversion
 */
export function decode(text: string, label: string): Result<Uint8Array<ArrayBuffer>, InvalidPem> {
  return decodeAll(text).flatMap(blocks => {
    const matches = blocks.filter(block => block.label === label);
    return matches.length === 1
      ? Result.ok(matches[0].bytes)
      : invalid(`Expected one ${label} block, found ${matches.length}`);
  });
}

/**
 * Encode bytes as one PEM block with 64-character lines, LF line endings and a final newline.
 *
 * @param label - Such as `CERTIFICATE`, `PUBLIC KEY` or `CERTIFICATE REQUEST`.
 * @param bytes - The DER bytes.
 * @returns The PEM text, or an InvalidPem for a label RFC 7468 does not allow.
 * @example
 * ```ts
 * Pem.encode("DATA", Uint8Array.of(42)); // A PEM block with body Kg==
 * ```
 * @category conversion
 */
export const encode = /* @__PURE__ */ Result.fn(function* encode(label: string, bytes: Uint8Array) {
  if (!labelPattern.test(label)) return yield* invalid("Invalid PEM label");
  const body = Str.chunks(Base64.encode(bytes), 64).getOrThrow();
  return [`-----BEGIN ${label}-----`, ...body, `-----END ${label}-----`, ""].join("\n");
});
