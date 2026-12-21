/** The RFC 7292 password KDF, exported as `Pkcs12.deriveKey`. @internal */
import * as Utf16 from "@d4ario0/stdx/Encoding/Utf16";
import * as Num from "@d4ario0/stdx/Num";
import { Result } from "@d4ario0/stdx/Result";
import type { Redacted } from "@d4ario0/stdx/Logging/Redacted";
import { CryptoError, fail, unredact } from "../_internal/crypto.ts";
import { sha1, sha256, type Hasher } from "./primitives.ts";
import * as Wasm from "./wasm/pkcs12-kdf/index.ts";

/** Parameters for {@link deriveKey}, normally read from the PFX being opened. */
export interface DeriveOptions {
  /** Diversifier for the output: an encryption key, a CBC IV or a MAC key. */
  readonly purpose: "key" | "iv" | "mac";
  /** Up to 64 KiB. */
  readonly salt: Uint8Array;
  /** From 1 to 2,000,000. */
  readonly iterations: number;
  /** Output size in bytes, from 1 to 64. */
  readonly length: number;
}

/** {@link deriveKey} with the hasher itself, as the PFX readers and writers call it. */
export const deriveWith: (hash: Hasher, secret: string | Redacted<string> | null, options: DeriveOptions) => Result<Uint8Array, CryptoError> = /* @__PURE__ */ Result.fn(function* deriveWith(hash: Hasher, secret: string | Redacted<string> | null, options: DeriveOptions) {
  const password = unredact(secret);
  const operation = "Pkcs12.deriveKey";
  if (hash !== sha1 && hash !== sha256) return yield* fail(operation, "UnsupportedAlgorithm", "Expected SHA-1 or SHA-256");
  const { salt, purpose, iterations, length } = options;
  const id = purpose === "key" ? 1 : purpose === "iv" ? 2 : purpose === "mac" ? 3 : 0 as const;
  if (!id || !Num.isSafeInteger(iterations) || !Num.isBetween(iterations, { min: 1, max: 2_000_000 }) ||
    !Num.isSafeInteger(length) || !Num.isBetween(length, { min: 1, max: 64 }) || salt.length > 65536 || (password?.length ?? 0) > 65536)
    return yield* fail(operation, "InvalidArgument", "Invalid PKCS#12 derivation parameters");

  return yield* Result.try(() => {
    // UTF-16BE with a two-byte NUL terminator; a null password has no bytes at all.
    const encoded = password === null ? new Uint8Array() : Utf16.encode(password + "\0", { endian: "be" });
    try {
      return Wasm.derive(hash === sha1 ? "SHA-1" : "SHA-256", encoded, salt, id, iterations, length)
        ?? deriveTs(hash, encoded, salt, id, iterations, length);
    } finally {
      encoded.fill(0);
    }
  }, cause => new CryptoError({ operation, kind: "ProviderError", cause, message: "Key derivation failed" }));
});

/**
 * The derivation in TypeScript, for runtimes that cannot compile the WebAssembly module and for
 * tests that compare the two. `encoded` is the UTF-16BE password with its terminator.
 */
export function deriveTs(hash: Hasher, encoded: Uint8Array, salt: Uint8Array, id: 1 | 2 | 3, iterations: number, length: number): Uint8Array {
  const block = hash.blockLen;
  const padded = (n: number) => Math.ceil(n / block) * block;
  const passwordSize = encoded.length;
  const passwordStart = block + padded(salt.length);
  const input = new Uint8Array(passwordStart + padded(passwordSize));
  const output = new Uint8Array(length);
  let digest: Uint8Array | undefined;
  try {
    input.fill(id, 0, block);
    for (let i = block; i < passwordStart; i++) input[i] = salt[(i - block) % salt.length];
    for (let i = passwordStart; i < input.length; i++) input[i] = encoded[(i - passwordStart) % passwordSize];
    for (let at = 0; at < length; at += hash.outputLen) {
      digest = hash(input);
      for (let round = 1; round < iterations; round++) {
        const previous: Uint8Array = digest;
        digest = hash(previous);
        previous.fill(0);
      }
      output.set(digest.subarray(0, length - at), at);
      if (at + digest.length >= length) break;
      // Add the repeated digest plus one to each big-endian block of I.
      for (let i = block; i < input.length; i += block) {
        let carry = 1;
        for (let j = block - 1; j >= 0; j--) {
          const sum = input[i + j] + digest[j % digest.length] + carry;
          input[i + j] = sum;
          carry = sum >> 8;
        }
      }
      digest.fill(0);
    }
    return output;
  } finally {
    digest?.fill(0);
    input.fill(0);
  }
}

/**
 * RFC 7292 Appendix B. A null password omits even the two-byte terminator.
 * The password is encoded as UTF-16BE, so non-ASCII passwords match other implementations.
 * Intermediate buffers are zeroed before returning.
 *
 * Only for existing PKCS#12 files. For new password hashing, use PBKDF2 from `Crypto` in `@d4ario0/stdx`.
 *
 * @param hash - `"SHA-1"` or `"SHA-256"`. Other values fail with `UnsupportedAlgorithm`.
 * @param password - Up to 65,536 UTF-16 code units, or `null` for no password, which differs from `""`.
 * @param options - Purpose, salt, iteration count and output length.
 * @returns The derived bytes or a `CryptoError`: `InvalidArgument` for an oversized password or invalid
 *   options, `UnsupportedAlgorithm` for another hash or `ProviderError` if derivation fails.
 * @example
 * ```ts
 * import { Pkcs12 } from "@d4ario0/pki";
 *
 * const salt = crypto.getRandomValues(new Uint8Array(16));
 * Pkcs12.deriveKey("SHA-1", "password", {
 *   purpose: "key", salt, iterations: 2048, length: 24,
 * }); // Result<Uint8Array, CryptoError>
 * ```
 * @category key derivation
 */
export const deriveKey = /* @__PURE__ */ Result.fn("Pkcs12.deriveKey")(function* (
  hash: "SHA-1" | "SHA-256", password: string | Redacted<string> | null, options: DeriveOptions,
) {
  const hasher = hash === "SHA-1" ? sha1 : hash === "SHA-256" ? sha256 : undefined;
  if (!hasher) return yield* fail("Pkcs12.deriveKey", "UnsupportedAlgorithm", "Expected SHA-1 or SHA-256");
  return yield* deriveWith(hasher, password, options);
});
