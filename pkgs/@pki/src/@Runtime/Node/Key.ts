/**
 * `Key.readPrivate` and `Key.encryptPkcs8` with PBKDF2 and AES-CBC on `node:crypto`. Same
 * arguments, results and errors as the portable functions. At 600,000 iterations a derivation
 * takes about 120 ms instead of about 900 ms. Keys without encryption gain nothing.
 *
 * @example
 * ```ts
 * import { NodeKey } from "@d4ario0/pki/Runtime/Node";
 *
 * function unlock(pem: string, password: string) {
 *   return NodeKey.readPrivate(pem, { password });
 * }
 * ```
 * @module
 */
import type { Redacted } from "@d4ario0/stdx/Logging/Redacted";
import { Result } from "@d4ario0/stdx/Result";
import { encryptWith, readPrivateWith, type EncryptOptions, type PrivateKey, type ReadOptions } from "../../_internal/key.ts";
import { nodeProvider } from "./NodeProvider.ts";

export type { EncryptOptions, PrivateKey, ReadOptions } from "../../_internal/key.ts";

/**
 * Read a private key from PKCS#8, encrypted PKCS#8, PKCS#1 or SEC1, in DER or PEM. See
 * `Key.readPrivate` for the accepted containers and encryption schemes.
 *
 * @param input - DER bytes, or PEM text with exactly one private key block.
 * @param options - `password` for encrypted PKCS#8, plain or wrapped in `Redacted`.
 * @returns The key, or a CryptoError: `InvalidKey` for malformed or inconsistent keys,
 *   `DecryptionFailed` for a wrong password, `InvalidArgument` when a password is missing, and
 *   `UnsupportedAlgorithm` for other key types or encryption schemes.
 * @example
 * ```ts
 * function unlock(pem: string, password: string) {
 *   return NodeKey.readPrivate(pem, { password });
 * }
 * ```
 * @category conversion
 */
export const readPrivate = Result.fn("NodeKey.readPrivate")(function* (input: Uint8Array | string, options: ReadOptions = {}) {
  return yield* readPrivateWith(input, options, nodeProvider);
});

/**
 * Write a private key as DER encrypted PKCS#8 with PBES2: PBKDF2-HMAC-SHA256, a random 16-byte
 * salt and AES-256-CBC with a random IV. Byte-compatible with `Key.encryptPkcs8`.
 *
 * @param key - The key to protect.
 * @param password - Plain or wrapped in `Redacted`. Encoded as UTF-8.
 * @param options - `iterations`, from 1,000 to 2,000,000. Defaults to 600,000.
 * @returns The DER bytes, or a CryptoError: `InvalidKey` for an invalid key, `InvalidArgument`
 *   for an out-of-range iteration count and `ProviderUnavailable` without secure randomness.
 * @example
 * ```ts
 * function protect(key: Key.PrivateKey, password: string) {
 *   return NodeKey.encryptPkcs8(key, password).flatMap(der => Pem.encode("ENCRYPTED PRIVATE KEY", der));
 * }
 * ```
 * @category encryption
 */
export const encryptPkcs8 = Result.fn("NodeKey.encryptPkcs8")(function* (key: PrivateKey, password: string | Redacted<string>, options: EncryptOptions = {}) {
  return yield* encryptWith(key, password, options, nodeProvider);
});
