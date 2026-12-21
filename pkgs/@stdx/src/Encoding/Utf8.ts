/**
 * Convert between strings and UTF-8 bytes. `encode` cannot fail. `decode` is strict: an invalid or
 * truncated sequence is a `DecodeError`, where the platform `TextDecoder` would insert U+FFFD replacement
 * characters and hide corrupted data. Choose `decode` when bytes come from a file, network or database you
 * need to trust, and the native decoder only when lossy output is acceptable.
 *
 * For UTF-16 see `Utf16`. Streaming decode of chunked bytes is `TextStream.decode`.
 *
 * @example
 * ```ts
 * import { Utf8 } from "@d4ario0/stdx";
 *
 * Utf8.encode("hé"); // Uint8Array [104, 195, 169]
 * Utf8.decode(new Uint8Array([104, 195, 169])).getOrThrow(); // "hé"
 * ```
 *
 * @module
 */

import { Result } from "../Result.ts";
import { TaggedError } from "../Data/TaggedErrors.ts";

/**
 * The bytes were not valid UTF-8.
 *
 * @category errors
 */
export class DecodeError extends /* @__PURE__ */ TaggedError("Utf8.DecodeError")<{
  cause: unknown;
  message: string;
}> {}

const enc = /* @__PURE__ */ new TextEncoder();
const dec = /* @__PURE__ */ new TextDecoder("utf-8", { fatal: true });
const decKeepBom = /* @__PURE__ */ new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * The UTF-8 bytes of a string.
 *
 * @param v - Any string. Lone surrogates are encoded as U+FFFD, as `TextEncoder` does.
 * @returns The bytes.
 * @example
 * ```ts
 * Utf8.encode("😀"); // Uint8Array [240, 159, 152, 128]
 * ```
 * @category encoding
 */
export const encode = (v: string): Uint8Array<ArrayBuffer> =>
  enc.encode(v);

/**
 * Decode bytes as strict UTF-8. A leading BOM is dropped unless `keepBom` is set.
 *
 * @param v - UTF-8 bytes.
 * @param options - `keepBom: true` returns a leading U+FEFF as part of the string, for formats
 *   where it is data rather than a marker (ASN.1 strings, for example).
 * @returns `Ok` with the string, or `Err` with a {@link DecodeError}.
 * @example
 * ```ts
 * Utf8.decode(new Uint8Array([0xff])); // Err(DecodeError)
 * Utf8.decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]), { keepBom: true }); // Ok("\uFEFFa")
 * ```
 * @category decoding
 */
export const decode = (v: Uint8Array, options?: { readonly keepBom?: boolean }): Result<string, DecodeError> =>
  Result.try(() => (options?.keepBom ? decKeepBom : dec).decode(v),
    (cause) => new DecodeError({ cause, message: "Invalid UTF-8" }));
