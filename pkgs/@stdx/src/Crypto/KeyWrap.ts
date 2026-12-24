/**
 * Wrap a key so it can be stored or sent: AES-KW with a symmetric wrapping key, or RSA-OAEP with SHA-256
 * and a key pair (wrap with the public key, unwrap with the private key). The key being wrapped must be
 * extractable. The wrapping key can stay non-extractable, which is the point: the secret never leaves the
 * runtime unprotected.
 *
 * The default format is `raw`, which suits symmetric keys. Use `pkcs8` or `jwk` for private keys. Both sides
 * must agree on the format and, when unwrapping, state the algorithm and usages the key should get.
 * Unwrapped keys are non-extractable by default. A failed unwrap is `UnwrapFailed`.
 *
 * @example
 * ```ts
 * import { Result } from "@d4ario0/stdx";
 * import { Aead, KeyWrap } from "@d4ario0/stdx/crypto";
 *
 * const result = await Result.gen(async function* () {
 *   const wrapping = yield* KeyWrap.generateKey();
 *   const key = yield* Aead.generateKey({ extractable: true });
 *   const bytes = yield* KeyWrap.wrap(key, wrapping);
 *   return KeyWrap.unwrap(bytes, wrapping, { algorithm: "AES-GCM", usages: ["decrypt"] });
 * });
 * if (!result.ok) console.warn(result.error.reason._tag);
 * ```
 *
 * @module
 */
import { Result } from "../Result.ts";
import { aes, checkKey, fail, input, native, provide, rsa, type KeyOptions, type AesSize } from "../_internal/crypto.ts";
import type { ImportOptions, Format } from "./KeyFormat.ts";

/** Formats accepted by Web Crypto wrapping operations. */
export type WrapFormat = Exclude<Format, "pem">;

/**
 * Generate a symmetric AES-KW key, defaulting to 256 bits.
 *
 * @returns A key or a `CryptoError` if the provider is unavailable or rejects the parameters.
 * @category keys
 */
export const generateKey = (options: KeyOptions & { length?: AesSize } = {}) =>
  Result.gen(async function* () {
    const web = yield* provide("KeyWrap.generateKey", options.provider);
    const params = yield* aes("KeyWrap.generateKey", "AES-KW", options.length ?? 256);
    return native("KeyWrap.generateKey", () => web.subtle.generateKey(
      params, options.extractable ?? false, ["wrapKey", "unwrapKey"]) as Promise<CryptoKey>);
  });

/**
 * Generate an RSA-OAEP key pair for wrapping with the public key and unwrapping with the private key.
 *
 * @returns A key pair or a `CryptoError` if the provider is unavailable or rejects the parameters.
 * @category keys
 */
export const generateKeyPair = (options: KeyOptions = {}) =>
  provide("KeyWrap.generateKeyPair", options.provider).map(web => native("KeyWrap.generateKeyPair", () =>
    web.subtle.generateKey(rsa("RSA-OAEP"), options.extractable ?? false, ["wrapKey", "unwrapKey"]) as Promise<CryptoKeyPair>));

const scheme = Result.fn(function* (operation: string, key: CryptoKey) {
  yield* checkKey(operation, key, "AES-KW", "RSA-OAEP");
  if (key.algorithm.name === "RSA-OAEP" && (key.algorithm as RsaHashedKeyAlgorithm).hash.name !== "SHA-256") {
    return fail(operation, "InvalidKey", "Expected RSA-OAEP with SHA-256");
  }
  return Result.ok(key.algorithm.name);
});

/**
 * Wrap an extractable key. The default raw format suits symmetric keys.
 *
 * @returns Wrapped bytes or a `CryptoError` for incompatible keys, a non-extractable input or an unsupported format.
 * @category key wrapping
 */
export const wrap = (key: CryptoKey, wrappingKey: CryptoKey, format: WrapFormat = "raw", provider?: Crypto) =>
  Result.gen(async function* () {
    const web = yield* provide("KeyWrap.wrap", provider);
    const name = yield* scheme("KeyWrap.wrap", wrappingKey);
    return native("KeyWrap.wrap", () => web.subtle.wrapKey(format, key, wrappingKey, name)).map(bytes => new Uint8Array(bytes));
  });

/**
 * Unwrap directly into a CryptoKey with the specified algorithm and usages.
 *
 * @returns The restored key or a `CryptoError` if the bytes cannot be unwrapped or imported with these settings.
 * @category key wrapping
 */
export const unwrap = (bytes: Uint8Array, wrappingKey: CryptoKey, options: ImportOptions & { format?: WrapFormat }) =>
  Result.gen(async function* () {
    const web = yield* provide("KeyWrap.unwrap", options.provider);
    const name = yield* scheme("KeyWrap.unwrap", wrappingKey);
    return native("KeyWrap.unwrap", () => web.subtle.unwrapKey(
      options.format ?? "raw", input(bytes), wrappingKey, name, options.algorithm,
      options.extractable ?? false, [...options.usages]));
  });
