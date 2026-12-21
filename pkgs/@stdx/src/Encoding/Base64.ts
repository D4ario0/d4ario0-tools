/**
 * Encode text or bytes and decode standard or URL-safe Base64 (RFC 4648).
 * The standard alphabet uses `+` and `/` and requires padding where needed.
 * The URL-safe alphabet uses `-` and `_`, omits padding on output and accepts
 * optional padding on input. Use {@link decodeUrlCanonical} for stricter input.
 *
 * Decoders return `DecodeError` for malformed input or, for string decoders, invalid UTF-8.
 *
 * @example
 * ```ts
 * import { Base64 } from "@d4ario0/stdx";
 *
 * Base64.encode("hi?>"); // "aGk/Pg=="
 * Base64.encodeUrl("hi?>"); // "aGk_Pg"
 * Base64.decodeStrUrl("aGk_Pg").getOrThrow(); // "hi?>"
 * ```
 *
 * @module
 */

import { Result } from "../Result.ts";
import { TaggedError } from "../Data/TaggedErrors.ts";
import * as Utf8 from "./Utf8.ts";
import { decodeBase64, encodeBase64 } from "../_internal/codec.ts";

/**
 * The input was not valid base64 for the alphabet used, or decoded to invalid UTF-8
 * (`decodeStr`, `decodeStrUrl`).
 *
 * @category errors
 */
export class DecodeError extends /* @__PURE__ */ TaggedError("Base64.DecodeError")<{
  cause: unknown;
  message: string;
}> {}

const toBytes = (v: string | Uint8Array): Uint8Array =>
  typeof v === "string" ? Utf8.encode(v) : v;

const toStr = (bytes: Uint8Array): Result<string, DecodeError> =>
  Utf8.decode(bytes).mapError((cause) => new DecodeError({ cause, message: "Invalid UTF-8" }));

// -- standard alphabet ----------------------------------------------------

/**
 * Encode text or bytes to padded base64 (standard alphabet).
 *
 * @param v - A string (encoded as UTF-8) or raw bytes.
 * @returns The base64 text.
 * @example
 * ```ts
 * Base64.encode("hi?>"); // "aGk/Pg=="
 * Base64.encode(new Uint8Array([1, 2, 3])); // "AQID"
 * ```
 * @category encoding
 */
export const encode = (v: string | Uint8Array): string =>
  encodeBase64(toBytes(v));

/**
 * Decode base64 (standard alphabet) to bytes. Padding is required and the URL-safe alphabet is rejected.
 *
 * @param v - Padded base64 text.
 * @returns `Ok` with the bytes, or `Err` with a {@link DecodeError}.
 * @example
 * ```ts
 * Base64.decode("AQID").getOrThrow(); // Uint8Array [1, 2, 3]
 * Base64.decode("not base64!!"); // Err(DecodeError)
 * ```
 * @category decoding
 */
export const decode = (v: string): Result<Uint8Array<ArrayBuffer>, DecodeError> =>
  Result.try(() => decodeBase64(v, { lastChunkHandling: "strict" }), (cause) => new DecodeError({ cause, message: "Invalid base64" }));

/**
 * Decode base64 (standard alphabet) to a UTF-8 string.
 *
 * @param v - Padded base64 text.
 * @returns `Ok` with the string, or `Err` with a {@link DecodeError} if the base64 is invalid
 *   or the bytes are not valid UTF-8 (never silently replaced).
 * @example
 * ```ts
 * Base64.decodeStr("aGk/Pg==").getOrThrow(); // "hi?>"
 * ```
 * @category decoding
 */
export const decodeStr = (v: string): Result<string, DecodeError> => decode(v).flatMap(toStr);

// -- URL-safe alphabet ----------------------------------------------------

/**
 * Encode text or bytes to unpadded base64url (URL-safe alphabet).
 *
 * @param v - A string (encoded as UTF-8) or raw bytes.
 * @returns The base64url text.
 * @example
 * ```ts
 * Base64.encodeUrl("hi?>"); // "aGk_Pg"
 * ```
 * @category encoding
 */
export const encodeUrl = (v: string | Uint8Array): string =>
  encodeBase64(toBytes(v), { alphabet: "base64url", omitPadding: true });

/**
 * Decode base64url (URL-safe alphabet) to bytes. Padding is optional; the standard alphabet is rejected.
 *
 * @param v - base64url text, padded or not.
 * @returns `Ok` with the bytes, or `Err` with a {@link DecodeError}.
 * @example
 * ```ts
 * Base64.decodeUrl("aGk_Pg").getOrThrow(); // Uint8Array of "hi?>"
 * Base64.decodeUrl("aGk/Pg=="); // Err(DecodeError): standard alphabet
 * ```
 * @category decoding
 */
export const decodeUrl = (v: string): Result<Uint8Array<ArrayBuffer>, DecodeError> =>
  Result.try(() => decodeBase64(v, { alphabet: "base64url", lastChunkHandling: "loose" }), (cause) => new DecodeError({ cause, message: "Invalid base64url" }));

/**
 * Decode base64url (URL-safe alphabet) to a UTF-8 string.
 *
 * @param v - base64url text, padded or not.
 * @returns `Ok` with the string, or `Err` with a {@link DecodeError} if the base64url is invalid
 *   or the bytes are not valid UTF-8 (never silently replaced).
 * @example
 * ```ts
 * Base64.decodeStrUrl("aGk_Pg").getOrThrow(); // "hi?>"
 * ```
 * @category decoding
 */
export const decodeStrUrl = (v: string): Result<string, DecodeError> => decodeUrl(v).flatMap(toStr);

/**
 * Decode only the exact unpadded form produced by {@link encodeUrl}.
 * Rejects whitespace, padding and nonzero unused bits.
 * @example
 * ```ts
 * Base64.decodeUrlCanonical("YQ"); // Ok(Uint8Array [97])
 * Base64.decodeUrlCanonical("YQ=="); // Err(DecodeError)
 * ```
 * @category decoding
 */
export const decodeUrlCanonical = /* @__PURE__ */ Result.fn(function* decodeUrlCanonical(v: string) {
  const decoded = decodeUrl(v);
  if (!decoded.ok) return yield* decoded;
  if (encodeUrl(decoded.value) === v) return decoded.value;
  return yield* Result.error(new DecodeError({ cause: undefined, message: "Noncanonical base64url" }));
});
