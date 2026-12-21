/**
 * Authenticated encryption with AES-GCM: it hides the message and detects any change to it. Use it
 * for data you store or send and later read back. For a password, use `Password`; for a shared secret
 * between two parties, derive a key with `KeyAgreement` and `Kdf.hkdf` first.
 *
 * `generateKey` makes a 256-bit key (128, 192 and 256 are allowed) that is non-extractable by default;
 * `key` imports raw bytes. Each encryption draws a fresh 12-byte IV. Store it next to the ciphertext, which
 * already includes the 16-byte authentication tag. The optional `additionalData` is authenticated but not
 * encrypted: decryption fails unless the reader supplies the same value, which binds a ciphertext to its
 * context (a record id, a schema version). A tampered ciphertext, a wrong key or different additional data
 * all fail the same way, as `DecryptionFailed`.
 *
 * @example
 * ```ts
 * import { Result } from "@d4ario0/stdx";
 * import { Aead } from "@d4ario0/stdx/Crypto";
 *
 * const result = await Result.gen(async function* () {
 *   const key = yield* Aead.generateKey();
 *   const sealed = yield* Aead.encrypt("hello", key, { additionalData: "v1" });
 *   return Aead.decrypt(sealed, key, { additionalData: "v1" });
 * });
 * if (!result.ok) console.warn(result.error.reason._tag);
 * ```
 *
 * @module
 */
import { Result } from "../Result.ts";
import { aes, fail, input, native, provide, type AesSize, type KeyOptions } from "../_internal/crypto.ts";

/** Binary values needed to open an AES-GCM message. */
export interface Sealed {
  iv: Uint8Array;
  ciphertext: Uint8Array;
}

/** Additional data is authenticated but remains outside the ciphertext. */
export interface Options {
  additionalData?: string | Uint8Array;
  provider?: Crypto;
}

/**
 * Create an AES-GCM key. Defaults to 256 bits and non-extractable.
 *
 * @returns A key or a `CryptoError` if the provider is unavailable or rejects the parameters.
 * @category keys
 */
export const generateKey = (options: KeyOptions & { length?: AesSize } = {}) =>
  Result.gen(async function* () {
    const web = yield* provide("Aead.generateKey", options.provider);
    const params = yield* aes("Aead.generateKey", "AES-GCM", options.length ?? 256);
    return native("Aead.generateKey", () => web.subtle.generateKey(
      params, options.extractable ?? false, ["encrypt", "decrypt"]) as Promise<CryptoKey>);
  });

/**
 * Import 16, 24 or 32 raw key bytes.
 *
 * @returns A non-extractable key by default, or a `CryptoError` if the provider is unavailable or rejects the bytes.
 * @category keys
 */
export const key = (bytes: Uint8Array, options: KeyOptions = {}) =>
  provide("Aead.key", options.provider).map(web => native("Aead.key", () => web.subtle.importKey(
    "raw", input(bytes), "AES-GCM", options.extractable ?? false, ["encrypt", "decrypt"])));

function parameters(operation: string, iv: Uint8Array, options: Options) {
  return iv.length === 12
    ? Result.ok({ name: "AES-GCM", iv: input(iv), tagLength: 128, additionalData: input(options.additionalData ?? "") })
    : fail(operation, "InvalidArgument", "Expected a 12-byte IV");
}

/**
 * Encrypt UTF-8 text or bytes with a fresh IV.
 *
 * @returns The IV and tagged ciphertext, or a `CryptoError` for an incompatible key or provider failure.
 * @category encryption
 */
export const encrypt = (value: string | Uint8Array, key: CryptoKey, options: Options = {}) =>
  Result.gen(async function* () {
    const web = yield* provide("Aead.encrypt", options.provider);
    const iv = web.getRandomValues(new Uint8Array(12));
    const params = yield* parameters("Aead.encrypt", iv, options);
    return native("Aead.encrypt", () => web.subtle.encrypt(params, key, input(value)))
      .map(data => ({ iv, ciphertext: new Uint8Array(data) }));
  });

/**
 * Verify the tag and return plaintext bytes. Supply the same additional data as for encryption.
 *
 * @returns Plaintext or a `CryptoError`: `InvalidArgument` for an IV other than 12 bytes,
 *   `DecryptionFailed` when authentication fails.
 * @category encryption
 */
export const decrypt = (sealed: Sealed, key: CryptoKey, options: Options = {}) =>
  Result.gen(async function* () {
    const web = yield* provide("Aead.decrypt", options.provider);
    const params = yield* parameters("Aead.decrypt", sealed.iv, options);
    return native("Aead.decrypt", () => web.subtle.decrypt(params, key, input(sealed.ciphertext)))
      .map(data => new Uint8Array(data));
  });
