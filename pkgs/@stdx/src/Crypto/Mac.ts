/**
 * Message authentication codes with HMAC over SHA-2. Use a MAC when two parties share a key and one
 * must be sure a message came from the other and was not changed, for example a signed cookie or a webhook.
 * When they do not share a key, use `Signature`.
 *
 * `generateKey` takes the hash (SHA-256 by default) and makes a non-extractable key; `key` imports raw
 * bytes. `verify` uses Web Crypto's HMAC verification and returns `Ok(false)` for a wrong tag. It returns an error only
 * when the key is unusable. Sign and verify exactly the same bytes: text is UTF-8, including any whitespace.
 *
 * @example
 * ```ts
 * import { Result } from "@d4ario0/stdx";
 * import { Base64 } from "@d4ario0/stdx";
 * import { Mac } from "@d4ario0/stdx/Crypto";
 *
 * const signed = await Result.gen(async function* () {
 *   const key = yield* Mac.generateKey();
 *   const payload = "quantity=42";
 *   const tag = yield* Mac.sign(payload, key);
 *   const verified = yield* Mac.verify(payload, tag, key);
 *   return Result.ok({ tag: Base64.encodeUrl(tag), verified });
 * });
 *
 * if (signed.ok) console.log(signed.value.verified); // true
 * ```
 *
 * @module
 */
import { Result } from "../Result.ts";
import { fail, input, native, provide, supported, type Algorithm } from "../_internal/crypto.ts";
export { CryptoError, Algorithm } from "../_internal/crypto.ts";

function parameters(operation: string, hash: Algorithm) {
  return supported(hash)
    ? Result.ok({ name: "HMAC", hash })
    : fail(operation, "UnsupportedAlgorithm", "Unsupported HMAC algorithm");
}

function check(operation: string, key: CryptoKey) {
  const algorithm = key.algorithm as HmacKeyAlgorithm;
  return algorithm.name === "HMAC" && supported(algorithm.hash.name)
    ? Result.ok(key)
    : fail(operation, "InvalidKey", "Expected an HMAC key with a SHA-2 hash");
}

/**
 * Generate a non-extractable HMAC key for signing and verification.
 *
 * @param algorithm - SHA-2 hash to bind to the key. Defaults to SHA-256.
 * @param provider - Optional Web Crypto provider for this call.
 * @returns A secret CryptoKey or a CryptoError if generation fails.
 * @example
 * ```ts
 * (await Mac.generateKey("SHA-512")).getOrThrow().extractable; // false
 * ```
 * @category keys
 */
export const generateKey = (algorithm: Algorithm = "SHA-256", provider?: Crypto) =>
  Result.gen(async function* () {
    const web = yield* provide("generateKey", provider);
    const params = yield* parameters("generateKey", algorithm);
    return native("generateKey",
      () => web.subtle.generateKey(params, false, ["sign", "verify"]) as Promise<CryptoKey>);
  });

/**
 * Import existing secret bytes as a non-extractable HMAC key.
 *
 * @param v - Non-empty secret bytes. The caller retains the original buffer.
 * @param algorithm - SHA-2 hash to bind to the key. Defaults to SHA-256.
 * @param provider - Optional Web Crypto provider for this call.
 * @returns A secret CryptoKey or a CryptoError for an invalid key or unavailable provider.
 * @example
 * ```ts
 * const secret = crypto.getRandomValues(new Uint8Array(32));
 * const key = await Mac.key(secret);
 * if (key.ok) console.log(key.value.extractable); // false
 * ```
 * @category keys
 */
export const key = (v: Uint8Array, algorithm: Algorithm = "SHA-256", provider?: Crypto) =>
  Result.gen(async function* () {
    const web = yield* provide("importKey", provider);
    if (!v.byteLength) return fail("importKey", "InvalidKey", "Empty HMAC key");
    const params = yield* parameters("importKey", algorithm);
    return native("importKey",
      () => web.subtle.importKey("raw", input(v), params, false, ["sign", "verify"]));
  });

/**
 * Authenticate a message using the hash bound to the key.
 *
 * @param v - UTF-8 text or raw bytes.
 * @param key - HMAC key with sign usage.
 * @param provider - Optional Web Crypto provider for this call.
 * @returns The full tag or a CryptoError for an incompatible key or provider failure.
 * @example
 * ```ts
 * const key = (await Mac.generateKey()).getOrThrow();
 * (await Mac.sign("hello", key)).getOrThrow().length; // 32
 * ```
 * @category authentication
 */
export const sign = (v: string | Uint8Array, key: CryptoKey, provider?: Crypto) =>
  Result.gen(async function* () {
    const web = yield* provide("sign", provider);
    yield* check("sign", key);
    return native("sign", () => web.subtle.sign("HMAC", key, input(v))).map(tag => new Uint8Array(tag));
  });

/**
 * Verify a complete HMAC tag with Web Crypto.
 *
 * @param v - UTF-8 text or raw bytes to authenticate.
 * @param tag - Expected tag bytes, decoded from their transport encoding.
 * @param key - HMAC key with verify usage.
 * @param provider - Optional Web Crypto provider for this call.
 * @returns Ok(false) for a mismatch. Incompatible keys and provider failures give CryptoError.
 * @example
 * ```ts
 * const key = (await Mac.generateKey()).getOrThrow();
 * const tag = (await Mac.sign("hello", key)).getOrThrow();
 * (await Mac.verify("changed", tag, key)).getOrThrow(); // false
 * ```
 * @category authentication
 */
export const verify = (v: string | Uint8Array, tag: Uint8Array, key: CryptoKey, provider?: Crypto) =>
  Result.gen(async function* () {
    const web = yield* provide("verify", provider);
    yield* check("verify", key);
    return native("verify", () => web.subtle.verify("HMAC", key, input(tag), input(v)));
  });
