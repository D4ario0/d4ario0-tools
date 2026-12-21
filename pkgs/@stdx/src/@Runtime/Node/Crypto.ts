/**
 * Hash data, authenticate messages, derive keys, encrypt and sign with `node:crypto`. Operations are
 * synchronous and include algorithms Web Crypto lacks (SHA-3, MD5, scrypt, ChaCha20-Poly1305) and
 * the legacy RSA-SHA1 and OAEP-SHA1 that older systems require. For certificates and keystores use
 * `@d4ario0/pki/Runtime/Node`.
 *
 * Cloudflare Workers may support only some of these APIs. Use `Crypto` from `@d4ario0/stdx` for
 * portable operations.
 *
 * Fallible operations return a `Result` with a `CryptoError`. Text is UTF-8. Binary results are
 * plain `Uint8Array`s.
 *
 * @example
 * ```ts
 * import { Hex } from "@d4ario0/stdx";
 * import { NodeCrypto } from "@d4ario0/stdx/Runtime/Node";
 *
 * const hex = NodeCrypto.Hash.digest("SHA-256", "abc").map(Hex.encode);
 * ```
 * @module
 */
export * as Hash from "./Crypto/Hash.ts";
export * as Mac from "./Crypto/Mac.ts";
export * as Kdf from "./Crypto/Kdf.ts";
export * as Cipher from "./Crypto/Cipher.ts";
export * as Rsa from "./Crypto/Rsa.ts";
export * as SecureRandom from "../../Crypto/SecureRandom.ts";
export { CryptoError, isCryptoError } from "../../Crypto/CryptoError.ts";
