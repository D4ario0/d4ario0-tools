/**
 * `Pkcs12.parse`, `identity` and `create` with PBKDF2, AES-CBC and 3DES-CBC on `node:crypto`.
 * Same arguments, results and errors as the portable functions, plus an opt-in OpenSSL reader
 * for trusted single-key files. The RFC 7292 KDF and RC2 have no `node:crypto` equivalent; the
 * KDF runs in WebAssembly as in the portable functions, so legacy RC2/3DES keystores read at
 * the same speed either way.
 *
 * @example
 * ```ts
 * import { NodePkcs12 } from "@d4ario0/pki/Runtime/Node";
 *
 * function signer(pfx: Uint8Array, password: string) {
 *   return NodePkcs12.identity(pfx, password, Date.now() / 1000);
 * }
 * ```
 * @module
 */
import type { KeyObject, X509Certificate } from "node:crypto";
import * as nodeCrypto from "node:crypto";
import type { Redacted } from "@d4ario0/stdx/Logging/Redacted";
import { Result } from "@d4ario0/stdx/Result";
import { CryptoError } from "@d4ario0/stdx/Crypto/CryptoError";
import { fail, unredact } from "../../_internal/crypto.ts";
import { checkEnvelope, createWith, identityReader, reader, type Contents } from "../../_internal/pkcs12.ts";
import type { CreateOptions } from "../../Pkcs12.ts";
import { nodeProvider } from "./NodeProvider.ts";

export type { Bag, Contents } from "../../_internal/pkcs12.ts";
export type { CreateOptions } from "../../Pkcs12.ts";
export type { Identity } from "../../_internal/identity.ts";

/**
 * Read every private key and certificate in a PFX, without selecting or trusting one.
 * Authenticate before decrypting. Returned key bytes belong to the caller: zero them when done.
 * RC2, and 3DES where the OpenSSL build lacks it, run in TypeScript.
 *
 * @param bytes - The DER or BER encoded PFX. It is not modified.
 * @param password - Plain or wrapped in `Redacted`. `null` derives keys with no password at all,
 *   which differs from the empty string.
 * @returns Key bags as unencrypted PKCS#8 and certificate bags as DER, with their friendly names
 *   and local key ids. Fails with `IntegrityFailed` for a wrong password or damaged file,
 *   `UnsupportedAlgorithm` for unknown encryption, and `InvalidArgument` for malformed or
 *   oversized input.
 * @example
 * ```ts
 * function inspect(pfx: Uint8Array, password: string) {
 *   return NodePkcs12.parse(pfx, password).map(store => store.certificates.length);
 * }
 * ```
 * @category parsing
 */
const read = /* @__PURE__ */ reader(nodeProvider);
export const parse = Result.fn("NodePkcs12.parse")(function* (bytes: Uint8Array, password: string | Redacted<string> | null) {
  return yield* read(bytes, password);
});

/**
 * Write a PFX in the format OpenSSL 3 exports by default: PBES2 (PBKDF2-HMAC-SHA256 and
 * AES-256-CBC) for the key and certificates, and an HMAC-SHA256 MAC. See `Pkcs12.create`.
 * PBKDF2 runs natively and the RFC 7292 MAC key derivation in WebAssembly: about 0.4 s at the
 * default 600,000 iterations, against about 1.4 s portable.
 *
 * @param options - The key, certificates and encryption settings.
 * @param password - Plain or wrapped in `Redacted`. Encoded as UTF-8 for PBES2 and as UTF-16 for the MAC.
 * @returns The DER PFX. Fails with `InvalidArgument` for invalid certificates or settings,
 *   `InvalidKey` when the key does not match the first certificate, and `ProviderUnavailable`
 *   without secure randomness.
 * @example
 * ```ts
 * function archive(key: Key.PrivateKey, leaf: Uint8Array, ca: Uint8Array, password: string) {
 *   return NodePkcs12.create({ key, certificates: [leaf, ca] }, password);
 * }
 * ```
 * @category construction
 */
export const create = Result.fn("NodePkcs12.create")(function* (options: CreateOptions, password: string | Redacted<string>) {
  return yield* createWith(options, password, nodeProvider);
});

/** `crypto.parsePKCS12`: present in Node 26.15 (earliest version unverified), absent from `@types/node` 26.6. */
type NativeParser = (bytes: Uint8Array, options: { passphrase: string }) => {
  privateKey: KeyObject | null;
  certificate: X509Certificate | null;
  additionalCertificates: X509Certificate[];
};
const nativeParser = (nodeCrypto as { parsePKCS12?: NativeParser }).parsePKCS12;

function nativeError(cause: unknown) {
  const code = cause instanceof Error && "code" in cause ? cause.code : undefined;
  const operation = "Pkcs12.identity";
  if (code === "ERR_OSSL_PKCS12_MAC_VERIFY_FAILURE")
    return new CryptoError({ operation, kind: "IntegrityFailed", message: "Incorrect password or damaged PKCS#12 file" });
  if (code === "ERR_CRYPTO_UNSUPPORTED_OPERATION" || code === "ERR_OSSL_EVP_UNSUPPORTED")
    return new CryptoError({ operation, kind: "UnsupportedAlgorithm", message: "Unsupported PKCS#12 algorithm" });
  return new CryptoError({ operation, kind: "ProviderError", cause, message: "Native PKCS#12 import failed" });
}

// OpenSSL returns only the first key. Check the envelope and the iteration budget ourselves first,
// so oversized counts fail before OpenSSL derives anything.
const readSingle = Result.fn("NodePkcs12.readSingle")(function* (parser: NativeParser, bytes: Uint8Array, password: string) {
  yield* checkEnvelope(bytes, password);
  const { privateKey, certificate, additionalCertificates } = yield* Result.try(
    () => parser(bytes, { passphrase: password }), nativeError);
  if (!privateKey || !["rsa", "rsa-pss", "ec", "ed25519"].includes(privateKey.asymmetricKeyType ?? ""))
    return yield* fail("Pkcs12.identity", "InvalidKey", "Expected an RSA, EC or Ed25519 private key");
  if (!certificate)
    return yield* fail("Pkcs12.identity", "InvalidCertificate", "Missing matching certificate");
  return yield* Result.try((): Contents => {
    const certificates = [certificate, ...additionalCertificates].map(cert => ({ value: new Uint8Array(cert.raw) }));
    const der = privateKey.export({ type: "pkcs8", format: "der" });
    const value = new Uint8Array(der);
    der.fill(0);
    return { keys: [{ value }], certificates };
  }, nativeError);
});

const full = /* @__PURE__ */ identityReader(parse);
const single = nativeParser
  ? /* @__PURE__ */ identityReader((bytes, password) => readSingle(nativeParser, bytes, unredact(password)))
  : undefined;

/** Options for {@link identity}. */
export interface IdentityOptions {
  /**
   * Read with OpenSSL's `crypto.parsePKCS12` after checking the MAC and iteration counts. It
   * returns only the first key and drops bag attributes, so use it only for trusted files known
   * to hold one key. Ignored where Node lacks `parsePKCS12`. Defaults to `false`.
   */
  readonly trustedSingleKey?: boolean;
}

/**
 * Find the one RSA, EC or Ed25519 signing key whose certificate is valid at `now`, as
 * `Pkcs12.identity` does. All private keys read from the file are zeroed after selection.
 * Chain trust and revocation are still the caller's responsibility.
 *
 * @param bytes - The PFX bytes.
 * @param password - The PFX password, plain or wrapped in `Redacted`.
 * @param now - Unix seconds at which the certificate must be valid, e.g. `Date.now() / 1000`.
 * @param options - See {@link IdentityOptions}.
 * @returns The private key, certificate and certificate details. Fails with `InvalidKey` when
 *   there is no supported signing key, `InvalidCertificate` when no single valid signing
 *   certificate matches, and the errors of {@link parse} otherwise.
 * @example
 * ```ts
 * function signer(pfx: Uint8Array, password: string) {
 *   return NodePkcs12.identity(pfx, password, Date.now() / 1000, { trustedSingleKey: true });
 * }
 * ```
 * @category inspection
 */
export const identity = Result.fn("NodePkcs12.identity")(function* (
  bytes: Uint8Array, password: string | Redacted<string>, now: number, options: IdentityOptions = {},
) {
  return yield* (single && options.trustedSingleKey === true ? single(bytes, password, now) : full(bytes, password, now));
});
