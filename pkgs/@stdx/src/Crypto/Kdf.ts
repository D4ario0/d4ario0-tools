/**
 * Derive key bytes from a secret with HKDF or PBKDF2. Choose by what you have:
 *
 * - `hkdf` expands key material that is already random, such as a `KeyAgreement` result or a master key.
 *   Give each purpose its own `info` string so keys for different uses never match.
 * - `pbkdf2` stretches a low-entropy password, with an iteration count you choose. To store a password
 *   for later verification, use `Password` instead, which also manages the salt and the record format.
 *
 * The hash defaults to SHA-256 (SHA-2 only) and the output to 32 bytes. Lengths are in bytes. A password
 * may be wrapped in `Redacted`. Both functions return a `CryptoError` for an unsupported hash or an invalid
 * length.
 *
 * @example
 * ```ts
 * import { Kdf } from "@d4ario0/stdx/crypto";
 * const secret = crypto.getRandomValues(new Uint8Array(32));
 * const salt = crypto.getRandomValues(new Uint8Array(16));
 * const bytes = await Kdf.hkdf(secret, { salt, info: "app/v1" });
 * ```
 *
 * @module
 */
import * as Num from "../Num.ts";
import { Result } from "../Result.ts";
import type { Redacted } from "../Logging/Redacted.ts";
import { fail, input, native, provide, supported, unredact, type Algorithm } from "../_internal/crypto.ts";

/** Common key derivation parameters. */
export interface Options {
  salt: Uint8Array;
  /** Defaults to SHA-256. */
  hash?: Algorithm;
  /** Output bytes, default 32. */
  length?: number;
  provider?: Crypto;
}

function params(operation: string, options: Options) {
  const { hash = "SHA-256", length = 32 } = options;
  if (!supported(hash)) return fail(operation, "UnsupportedAlgorithm", "Expected SHA-2");
  if (!Num.isSafeInteger(length) || !Num.isBetween(length, { min: 1, max: 0x1fffffff })) {
    return fail(operation, "InvalidArgument", "Invalid output length");
  }
  return Result.ok({ hash, salt: input(options.salt), bits: length * 8 });
}

/**
 * Derive a context-specific key from high-entropy secret bytes.
 *
 * @returns Derived bytes (32 by default) or a `CryptoError` for an unsupported hash, invalid length or provider failure.
 * @category key derivation
 */
export const hkdf = (secret: Uint8Array, options: Options & { info: string | Uint8Array }) =>
  Result.gen(async function* () {
    const web = yield* provide("Kdf.hkdf", options.provider);
    const { hash, salt, bits } = yield* params("Kdf.hkdf", options);
    const info = input(options.info);
    return native("Kdf.hkdf", () => web.subtle.importKey("raw", input(secret), "HKDF", false, ["deriveBits"]))
      .map(key => native("Kdf.hkdf", () => web.subtle.deriveBits({ name: "HKDF", hash, salt, info }, key, bits)))
      .map(derived => new Uint8Array(derived));
  });

/**
 * Derive bytes with an explicit PBKDF2 iteration count and salt.
 *
 * @returns Derived bytes (32 by default) or a `CryptoError` for invalid parameters or provider failure.
 * @category key derivation
 */
export const pbkdf2 = (password: string | Uint8Array | Redacted<string | Uint8Array>, options: Options & { iterations: number }) =>
  Result.gen(async function* () {
    const web = yield* provide("Kdf.pbkdf2", options.provider);
    const { hash, salt, bits } = yield* params("Kdf.pbkdf2", options);
    const { iterations } = options;
    if (!Num.isSafeInteger(iterations) || !Num.isBetween(iterations, { min: 1, max: 0x7fffffff })) {
      return fail("Kdf.pbkdf2", "InvalidArgument", "Invalid iteration count");
    }
    return native("Kdf.pbkdf2", () => web.subtle.importKey("raw", input(unredact(password)), "PBKDF2", false, ["deriveBits"]))
      .map(key => native("Kdf.pbkdf2", () => web.subtle.deriveBits({ name: "PBKDF2", hash, salt, iterations }, key, bits)))
      .map(derived => new Uint8Array(derived));
  });
