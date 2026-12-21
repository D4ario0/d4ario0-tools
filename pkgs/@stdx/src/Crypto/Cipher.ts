/**
 * Unauthenticated AES-CTR and AES-CBC for protocol compatibility. Prefer Aead
 * for new applications. Authenticate the IV and ciphertext independently before
 * decrypting. Never reuse a counter block with the same CTR key.
 *
 * @example
 * ```ts
 * import { Cipher } from "@d4ario0/stdx/Crypto";
 *
 * const key = await Cipher.generateKey("AES-CBC");
 * const iv = crypto.getRandomValues(new Uint8Array(16));
 * if (key.ok) {
 *   const encrypted = await Cipher.encrypt("hello", key.value, { iv });
 *   // Authenticate both iv and encrypted.value before transport.
 *   if (encrypted.ok) console.log(encrypted.value.length); // 16
 * }
 * ```
 * @module
 */
import * as Num from "../Num.ts";
import { Result } from "../Result.ts";
import { aes, checkKey, fail, input, native, provide, type KeyOptions, type AesSize } from "../_internal/crypto.ts";

/**
 * Supported unauthenticated AES modes.
 * @category configuration
 */
export const Algorithm = /* @__PURE__ */ Object.freeze({ AesCtr: "AES-CTR", AesCbc: "AES-CBC" } as const);
export type Algorithm = typeof Algorithm[keyof typeof Algorithm];

/**
 * Generate a mode-specific key. Defaults to 256 bits.
 *
 * @returns A key or a `CryptoError` if the provider is unavailable or rejects the parameters.
 * @category keys
 */
export const generateKey = (algorithm: Algorithm, options: KeyOptions & { length?: AesSize } = {}) =>
  Result.gen(async function* () {
    const web = yield* provide("Cipher.generateKey", options.provider);
    if (algorithm !== "AES-CTR" && algorithm !== "AES-CBC")
      return fail("Cipher.generateKey", "UnsupportedAlgorithm", "Expected AES-CTR or AES-CBC");
    const params = yield* aes("Cipher.generateKey", algorithm, options.length ?? 256);
    return native("Cipher.generateKey", () => web.subtle.generateKey(
      params, options.extractable ?? false, ["encrypt", "decrypt"]) as Promise<CryptoKey>);
  });

/** Supply 16 bytes: a fresh unpredictable IV for CBC or a unique initial counter for CTR. */
export interface Options {
  iv: Uint8Array;
  /** Number of low-order counter bits for CTR, from 1 to 128. Defaults to 64. */
  counterLength?: number;
  provider?: Crypto;
}

const parameters = Result.fn(function* (operation: string, key: CryptoKey, options: Options) {
  yield* checkKey(operation, key, "AES-CBC", "AES-CTR");
  const { name } = key.algorithm;
  const iv = input(options.iv);
  if (iv.length !== 16) return fail(operation, "InvalidArgument", "Expected a 16-byte IV");
  if (name === "AES-CBC") return Result.ok({ name, iv });
  const length = options.counterLength ?? 64;
  if (!Num.isSafeInteger(length) || !Num.isBetween(length, { min: 1, max: 128 })) {
    return fail(operation, "InvalidArgument", "Invalid counter length");
  }
  return Result.ok({ name, counter: iv, length });
});

/**
 * Encrypt bytes using the key's mode. CBC applies PKCS#7 padding.
 *
 * @returns Ciphertext or a `CryptoError` for an incompatible key, invalid IV or counter length, or provider failure.
 * @category encryption
 */
export const encrypt = (value: string | Uint8Array, key: CryptoKey, options: Options) =>
  Result.gen(async function* () {
    const web = yield* provide("Cipher.encrypt", options.provider);
    const params = yield* parameters("Cipher.encrypt", key, options);
    return native("Cipher.encrypt", () => web.subtle.encrypt(params, key, input(value))).map(data => new Uint8Array(data));
  });

/**
 * Decrypt previously authenticated bytes using the original IV and counter settings.
 *
 * @returns Plaintext or a `CryptoError` for invalid settings, bad CBC padding or provider failure.
 *   Successful decryption does not prove authenticity.
 * @category encryption
 */
export const decrypt = (value: Uint8Array, key: CryptoKey, options: Options) =>
  Result.gen(async function* () {
    const web = yield* provide("Cipher.decrypt", options.provider);
    const params = yield* parameters("Cipher.decrypt", key, options);
    return native("Cipher.decrypt", () => web.subtle.decrypt(params, key, input(value))).map(data => new Uint8Array(data));
  });
