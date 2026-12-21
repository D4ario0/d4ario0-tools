/**
 * The PBE provider on `node:crypto`: native PBKDF2, AES-CBC and 3DES-CBC, through `NodeCrypto` from
 * `@d4ario0/stdx/Runtime/Node`. Shared by the Node adapters and not exported from
 * `@d4ario0/pki/Runtime/Node`. The RFC 7292 KDF and RC2 stay in TypeScript: OpenSSL exposes neither
 * through `node:crypto`.
 * @internal
 */
import { NodeCrypto } from "@d4ario0/stdx/Runtime/Node";
import { portable, type Provider } from "../../_internal/pbe.ts";

const { Cipher, Kdf } = NodeCrypto;

/** The portable provider with PBKDF2, AES-CBC decryption and, where available, 3DES-CBC decryption replaced by `node:crypto`. */
export const nodeProvider: Provider = {
  ...portable,
  aes: (key, iv, data) => Cipher.aesCbc.decrypt(key, iv, data),
  // Without native 3DES the shared reader falls back to its TypeScript implementation. Decide once,
  // before any decryption, so a padding error is never retried on another implementation.
  tripleDes: Cipher.hasTripleDes() ? (key, iv, data) => Cipher.tripleDesCbc.decrypt(key, iv, data) : undefined,
  pbkdf2: (hash, password, options) => Kdf.pbkdf2(hash, password, options),
};
