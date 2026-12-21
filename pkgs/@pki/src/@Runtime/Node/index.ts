/**
 * Node.js adapters for @d4ario0/pki: the synchronous password functions with PBKDF2, AES-CBC and
 * 3DES-CBC on `node:crypto`. Import from `@d4ario0/pki/Runtime/Node`; never re-exported from the root.
 *
 * - {@link NodeKey} reads and writes encrypted PKCS#8.
 * - {@link NodePkcs12} reads and creates password-protected keystores.
 * @module
 */
/** Encrypted PKCS#8 with native PBKDF2 and AES-CBC. */
export * as NodeKey from "./Key.ts";
/** PKCS#12 reading and writing with native PBKDF2, AES-CBC and 3DES-CBC. */
export * as NodePkcs12 from "./Pkcs12.ts";
