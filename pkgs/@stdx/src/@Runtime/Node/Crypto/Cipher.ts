/**
 * Block and authenticated ciphers on `node:crypto`: AES-CBC (PKCS#7 padding) and AES-GCM or
 * ChaCha20-Poly1305 AEAD. The AEAD output is `{ iv, ciphertext }` with the tag appended, the same
 * shape as `Crypto.Aead`, so either side can open what the other sealed with the same key bytes.
 *
 * @example
 * ```ts
 * import { NodeCrypto } from "@d4ario0/stdx/Runtime/Node";
 *
 * const key = NodeCrypto.SecureRandom.randomBytes(32).getOrThrow();
 * const sealed = NodeCrypto.Cipher.aead("AES-GCM", key).seal("secret");
 * ```
 * @module
 */
import { createCipheriv, createDecipheriv, getCiphers, randomBytes } from "node:crypto";
import { Result } from "../../../Result.ts";
import { bytes, cbc, fail, join, node, plain, type Cbc, type Input } from "./internal.ts";

export type { Cbc };

/**
 * AES-CBC with a 16, 24 or 32 byte key and a 16 byte IV. Unauthenticated: add a MAC.
 * @category encryption
 */
export const aesCbc: Cbc = /* @__PURE__ */ cbc("aesCbc", n => ({ 16: "aes-128-cbc", 24: "aes-192-cbc", 32: "aes-256-cbc" } as Record<number, string>)[n], 16);

/**
 * Triple DES in CBC mode (PKCS#7 padding) with a 16 byte (two-key) or 24 byte (three-key) key and an
 * 8 byte IV. Legacy: it exists for old PKCS#12 and PKCS#8 files. Unauthenticated, and not available on
 * every OpenSSL build; check {@link hasTripleDes}. Without support the operations fail with
 * `UnsupportedAlgorithm`.
 * @category encryption
 */
export const tripleDesCbc: Cbc = /* @__PURE__ */ cbc("tripleDesCbc", n => ({ 16: "des-ede-cbc", 24: "des-ede3-cbc" } as Record<number, string>)[n], 8);

/**
 * Whether this Node build has the Triple DES ciphers. Workers with `nodejs_compat` and OpenSSL builds
 * without legacy ciphers may not.
 * @category encryption
 */
export const hasTripleDes = (): boolean => {
  try {
    const available = new Set(getCiphers().map(cipher => cipher.toLowerCase()));
    return available.has("des-ede-cbc") && available.has("des-ede3-cbc");
  } catch {
    return false;
  }
};

/**
 * A nonce and a ciphertext with the 16-byte tag appended.
 * @category types
 */
export interface Sealed {
  readonly iv: Uint8Array;
  readonly ciphertext: Uint8Array;
}

/**
 * Authenticated cipher names.
 * @category types
 */
export type AeadAlgorithm = "AES-GCM" | "ChaCha20-Poly1305";

/**
 * Create an authenticated cipher. AES-GCM accepts 16, 24 or 32 bytes; ChaCha20-Poly1305 requires 32.
 * Each `seal` draws a fresh 12-byte IV.
 * @returns A cipher whose `seal` and `open` operations report invalid key lengths as `InvalidKey`.
 * @category encryption
 */
export function aead(algorithm: AeadAlgorithm, key: Uint8Array) {
  const gcm: Record<number, string> = { 16: "aes-128-gcm", 24: "aes-192-gcm", 32: "aes-256-gcm" };
  const name = algorithm === "AES-GCM" ? gcm[key.length] : key.length === 32 ? "chacha20-poly1305" : undefined;
  const check = name ? Result.ok(name) : fail("aead", "InvalidKey", `Unsupported key length ${key.length}`);
  return {
    seal: (data: Input, options: { additionalData?: Input } = {}) => check.flatMap(cipher =>
      node("aead.seal", () => {
        const iv = randomBytes(12);
        const c = createCipheriv(cipher as "aes-256-gcm", key, iv, { authTagLength: 16 });
        if (options.additionalData) c.setAAD(bytes(options.additionalData));
        const body = join(c.update(bytes(data)), c.final(), c.getAuthTag());
        return { iv: plain(iv), ciphertext: body } satisfies Sealed;
      })),
    open: (sealed: Sealed, options: { additionalData?: Input } = {}) =>
      sealed.iv.length !== 12 ? fail("aead.open", "InvalidArgument", "IV must be 12 bytes")
        : sealed.ciphertext.length < 16 ? fail("aead.open", "DecryptionFailed", "Ciphertext shorter than the tag")
        : check.flatMap(cipher => node("aead.open", () => {
          const d = createDecipheriv(cipher as "aes-256-gcm", key, sealed.iv, { authTagLength: 16 });
          if (options.additionalData) d.setAAD(bytes(options.additionalData));
          d.setAuthTag(sealed.ciphertext.subarray(sealed.ciphertext.length - 16));
          return join(d.update(sealed.ciphertext.subarray(0, -16)), d.final());
        }, "DecryptionFailed")),
  };
}
