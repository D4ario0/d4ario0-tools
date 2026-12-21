/**
 * Read and write public and private keys: RSA, RSA-PSS, EC on P-256, P-384 and P-521, Ed25519
 * and X25519. Keys are plain readonly data, so they can be compared, stored or handed to a
 * provider without a key object.
 *
 * Readers accept DER or PEM in every common container: SubjectPublicKeyInfo (`PUBLIC KEY`),
 * PKCS#1 (`RSA PUBLIC KEY`, `RSA PRIVATE KEY`), PKCS#8 v1 and v2 (`PRIVATE KEY`), encrypted
 * PKCS#8 (`ENCRYPTED PRIVATE KEY`) and SEC1 (`EC PRIVATE KEY`). Writers produce the
 * interoperable formats only: SubjectPublicKeyInfo, PKCS#8 and encrypted PKCS#8.
 *
 * Every key is checked when it is read. EC points must be on the curve, RSA private components
 * must agree with each other, and a public key stored next to a private key must be the one
 * the private key derives.
 *
 * @example
 * ```ts
 * import { Key } from "@d4ario0/pki";
 *
 * const pair = await Key.generate({ type: "EC", curve: "P-256" });
 * const spki = pair.flatMap(key => Key.toSpki(key.publicKey)); // DER public key
 * ```
 * @module
 */
export {
  encryptPkcs8, encryptPkcs8Async, generate, matches, readPrivate, readPrivateAsync, readPublic, toPkcs8, toSpki,
  type Curve, type EncryptAsyncOptions, type EncryptOptions, type GenerateOptions, type Hash, type PrivateKey,
  type PssParameters, type PublicKey, type ReadAsyncOptions, type ReadOptions,
} from "./_internal/key.ts";
