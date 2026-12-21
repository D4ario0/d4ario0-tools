/**
 * One-shot SHA-2 digests on Web Crypto, plus SHA-1 for formats that still require it. Strings are
 * encoded as UTF-8 first, so hash bytes when the exact encoding matters.
 *
 * `digest` defaults to SHA-256 and also takes `SHA-384` and `SHA-512`; `sha1` exists for legacy
 * interoperability only. A digest identifies content but proves nothing about who made it: use `Mac` when
 * both sides share a key, or `Signature` when they do not. For algorithms Web Crypto lacks, such as SHA-3,
 * use `NodeCrypto.Hash` from `@d4ario0/stdx/Runtime/Node`.
 *
 * @example
 * ```ts
 * import { Hex } from "@d4ario0/stdx";
 * import { Hash } from "@d4ario0/stdx/Crypto";
 * const hex = (await Hash.digest("abc")).map(Hex.encode).getOrThrow();
 * ```
 *
 * @module
 */
import { Result } from "../Result.ts";
import { fail, input, native, provide, supported, type Algorithm } from "../_internal/crypto.ts";
export { CryptoError, Algorithm } from "../_internal/crypto.ts";

/**
 * Compute a SHA-2 message digest.
 *
 * @param v - Text or the visible bytes of a typed array.
 * @param algorithm - SHA-256 by default. SHA-384 and SHA-512 are also supported.
 * @param provider - Optional Web Crypto provider for this call.
 * @returns The digest bytes or a CryptoError if Web Crypto cannot hash the input.
 * @example
 * ```ts
 * (await Hash.digest("abc", "SHA-384")).getOrThrow().length; // 48
 * ```
 * @category hashing
 */
export const digest = (v: string | Uint8Array, algorithm: Algorithm = "SHA-256", provider?: Crypto) =>
  Result.gen(async function* () {
    const web = yield* provide("digest", provider);
    if (!supported(algorithm)) return fail("digest", "UnsupportedAlgorithm", "Unsupported digest algorithm");
    return native("digest", () => web.subtle.digest(algorithm, input(v))).map(bytes => new Uint8Array(bytes));
  });

/**
 * Compute a SHA-1 digest, for formats that require it: XML-DSig and XAdES digests, Git object
 * ids, legacy checksums. SHA-1 is not collision resistant. Do not choose it for new designs,
 * and do not use it where an attacker could pick the input. It is deliberately not accepted
 * by {@link digest}, `Mac` or `Kdf`.
 *
 * @param v - UTF-8 text or raw bytes.
 * @param provider - Optional Web Crypto provider for this call.
 * @returns 20 bytes or a CryptoError if hashing fails.
 * @example
 * ```ts
 * Hex.encode((await Hash.sha1("abc")).getOrThrow()); // "a9993e364706816aba3e25717850c26c9cd0d89d"
 * ```
 * @category hashing
 */
export const sha1 = (v: string | Uint8Array, provider?: Crypto) =>
  Result.gen(async function* () {
    const web = yield* provide("digest", provider);
    return native("digest", () => web.subtle.digest("SHA-1", input(v))).map(bytes => new Uint8Array(bytes));
  });
