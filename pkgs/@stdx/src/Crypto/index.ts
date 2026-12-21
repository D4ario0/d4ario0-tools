/**
 * Hash, authenticate, encrypt and sign messages with Web Crypto. Generate, exchange and transport
 * keys as `CryptoKey` objects. Operations return asynchronous results with `CryptoError` on failure.
 *
 * For synchronous hashing, SHA-3, BLAKE, ChaCha or scrypt, use the noble libraries (`@noble/hashes`,
 * `@noble/ciphers`, `@noble/curves`) directly.
 *
 * @example
 * ```ts
 * import { Crypto } from "@d4ario0/stdx";
 *
 * const digest = await Crypto.Hash.digest("hello");
 * if (digest.ok) console.log(digest.value.length); // 32
 * ```
 * @module
 */
export * as Hash from "./Hash.ts";
export * as Mac from "./Mac.ts";
export * as Aead from "./Aead.ts";
export * as Cipher from "./Cipher.ts";
export * as Kdf from "./Kdf.ts";
export * as Password from "./Password.ts";
export * as Signature from "./Signature.ts";
export * as KeyAgreement from "./KeyAgreement.ts";
export * as KeyFormat from "./KeyFormat.ts";
export * as KeyWrap from "./KeyWrap.ts";
export { CryptoError, isCryptoError } from "./CryptoError.ts";
/** Secure random bytes, integers, UUIDv7 and ULID from Web Crypto. */
export * as SecureRandom from "./SecureRandom.ts";
/** Resolve the Web Crypto provider. */
export * as WebCrypto from "./WebCrypto.ts";
