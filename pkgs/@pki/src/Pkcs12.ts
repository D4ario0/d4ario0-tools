/**
 * Create password-protected PFX files or verify and extract their keys and certificates.
 * Reading supports PBES2 with AES or 3DES and legacy SHA-1 PBE with 3DES or RC2.
 *
 * The MAC is checked before any bag is parsed or decrypted. Inputs are limited to 16 MiB and
 * key derivation to 2,000,000 iterations, so an untrusted file cannot stall the thread forever.
 * Synchronous operations run in TypeScript.
 *
 * @example
 * ```ts
 * import { Pkcs12 } from "@d4ario0/pki";
 *
 * function certificateCount(pfx: Uint8Array, password: string) {
 *   return Pkcs12.parse(pfx, password).map(store => store.certificates.length);
 * }
 * ```
 * @module
 */
import { Result, type AsyncResult } from "@d4ario0/stdx/Result";
import type { CryptoError } from "@d4ario0/stdx/Crypto/CryptoError";
import type { Redacted } from "@d4ario0/stdx/Logging/Redacted";
import type * as Key from "./Key.ts";
import { createWith, identityReader, reader } from "./_internal/pkcs12.ts";
import { portable, withWebPbkdf2 } from "./_internal/pbe.ts";
import type { Contents } from "./_internal/pkcs12.ts";
import type { Identity } from "./_internal/identity.ts";

export type { Bag, Contents } from "./_internal/pkcs12.ts";
export { deriveKey, type DeriveOptions } from "./_internal/kdf.ts";

/**
 * Read every private key and certificate in a PFX, without selecting or trusting one.
 * Authenticate before decrypting. Returned key bytes belong to the caller: zero them when done.
 *
 * @param bytes - The DER or BER encoded PFX. It is not modified.
 * @param password - The integrity and privacy password, plain or wrapped in `Redacted`. `null` derives
 *   keys with no password at all, which differs from the empty string.
 * @returns Key bags as unencrypted PKCS#8 and certificate bags as DER, with their friendly
 *   names and local key ids. Fails with `IntegrityFailed` for a wrong password or damaged file,
 *   `UnsupportedAlgorithm` for unknown encryption, and `InvalidArgument` for malformed or
 *   oversized input.
 * @example
 * ```ts
 * function inspect(pfx: Uint8Array, password: string) {
 *   const store = Pkcs12.parse(pfx, password);
 *   if (!store.ok) console.warn(store.error.reason._tag);
 *   return store;
 * }
 * ```
 * @category parsing
 */
export const parse = reader(portable);

export { selectIdentity, type Identity } from "./_internal/identity.ts";

/**
 * Authenticate and select a unique signing identity at the supplied Unix second.
 * RSA, RSA-PSS, EC and Ed25519 keys qualify. The certificate must match a key bag,
 * allow signing under KeyUsage and have no unhandled critical extensions.
 * All private keys read from the file are zeroed after selection. Chain trust and revocation
 * are still the caller's responsibility.
 *
 * @param bytes - The PFX bytes.
 * @param password - The PFX password, plain or wrapped in `Redacted`.
 * @param now - Unix seconds at which the certificate must be valid, e.g. `Date.now() / 1000`.
 * @returns The private key, certificate and certificate details. Fails with `InvalidKey` when
 *   there is no supported signing key, `InvalidCertificate` when no single valid signing certificate matches,
 *   and the errors of {@link parse} otherwise.
 * @example
 * ```ts
 * function signer(pfx: Uint8Array, password: string) {
 *   return Pkcs12.identity(pfx, password, Date.now() / 1000);
 * }
 * ```
 * @category inspection
 */
export const identity = identityReader(parse);

/** What to put in a new PFX. See {@link create}. */
export interface CreateOptions {
  /** The private key. Its certificate must be the first entry of `certificates`. */
  readonly key?: Key.PrivateKey;
  /** DER certificates: the key's certificate first, then its chain. At most 64. */
  readonly certificates: readonly Uint8Array[];
  /** Label shown by keychains for the key and its certificate. */
  readonly friendlyName?: string;
  /**
   * PBKDF2 iterations for the key, the certificates and the MAC, from 1,000 to 2,000,000.
   * Defaults to 600,000, where a file with a key takes about 1.4 s. `createAsync` and
   * `NodePkcs12.create` run PBKDF2 natively and take about 0.4 s. The MAC key derivation has no
   * native equivalent and runs in WebAssembly where the runtime allows it.
   * OpenSSL uses 2,048, which is fast to brute force.
   */
  readonly iterations?: number;
  /** Encrypt the certificate bags too, as OpenSSL does. Defaults to `true`. */
  readonly encryptCertificates?: boolean;
}

/**
 * Write a PFX in the format OpenSSL 3 exports by default, which OpenSSL and Node read. Readers
 * without PBES2 support, such as older Windows and Java versions, cannot open it. The key is
 * a shrouded key bag and the certificates are encrypted, both with PBES2 (PBKDF2-HMAC-SHA256
 * and AES-256-CBC with random salts and IVs). Integrity uses an HMAC-SHA256 MAC. The key and
 * its certificate share a localKeyId, the SHA-1 of the certificate, and an optional friendly name.
 *
 * @param options - The key, certificates and encryption settings.
 * @param password - Plain or wrapped in `Redacted`. Encoded as UTF-8 for PBES2 and as UTF-16 for the MAC, as OpenSSL does.
 * @returns The DER PFX. Fails with `InvalidArgument` for invalid certificates or settings,
 *   `InvalidKey` when the key does not match the first certificate, and `ProviderUnavailable`
 *   without secure randomness.
 * @example
 * ```ts
 * function archive(leaf: Uint8Array, ca: Uint8Array, password: string) {
 *   return Pkcs12.create({ certificates: [leaf, ca] }, password);
 * }
 * ```
 * @category construction
 */
export function create(options: CreateOptions, password: string | Redacted<string>): Result<Uint8Array<ArrayBuffer>, CryptoError> {
  return createWith(options, password, portable);
}

/** Web Crypto settings for the asynchronous variants. */
export interface AsyncOptions {
  /** Web Crypto provider for PBKDF2. Defaults to `globalThis.crypto`. */
  readonly provider?: Crypto;
}

/**
 * Write a PFX using Web Crypto for PBKDF2. The MAC still uses the RFC 7292 KDF in TypeScript.
 *
 * @returns The result of {@link create}, or a `CryptoError` with reason `ProviderUnavailable` if Web Crypto
 *   is missing, `ProviderError` if PBKDF2 fails or `InvalidArgument` if 16 derivations are reached.
 * @example
 * ```ts
 * function archive(leaf: Uint8Array, password: string) {
 *   return Pkcs12.createAsync({ certificates: [leaf] }, password);
 * }
 * ```
 * @category construction
 */
export const createAsync: (options: CreateOptions & AsyncOptions, password: string | Redacted<string>) => AsyncResult<Uint8Array<ArrayBuffer>, CryptoError> =
  /* @__PURE__ */ Result.fn(async function* createAsync(options: CreateOptions & AsyncOptions, password: string | Redacted<string>) {
    return yield* withWebPbkdf2("Pkcs12.create", options?.provider, provider => createWith(options, password, provider));
  });

/**
 * Read a PFX using Web Crypto for PBES2 derivation. The MAC and legacy SHA-1 schemes still
 * run in TypeScript, and the iteration limits still apply.
 *
 * @returns The result of {@link parse}, or a `CryptoError` with reason `ProviderUnavailable` if Web Crypto
 *   is missing, `ProviderError` if PBKDF2 fails or `InvalidArgument` if 16 derivations are reached.
 * @example
 * ```ts
 * function count(pfx: Uint8Array, password: string) {
 *   return Pkcs12.parseAsync(pfx, password).map(store => store.certificates.length);
 * }
 * ```
 * @category parsing
 */
export const parseAsync: (bytes: Uint8Array, password: string | Redacted<string> | null, options?: AsyncOptions) => AsyncResult<Contents, CryptoError> =
  /* @__PURE__ */ Result.fn(async function* parseAsync(bytes: Uint8Array, password: string | Redacted<string> | null, options: AsyncOptions = {}) {
    return yield* withWebPbkdf2("Pkcs12.parse", options.provider, provider => reader(provider)(bytes, password));
  });

/**
 * Select a signing identity using Web Crypto for PBKDF2. See {@link parseAsync} for what stays in TypeScript.
 *
 * @returns The result of {@link identity}, or a `CryptoError` with reason `ProviderUnavailable` if Web Crypto
 *   is missing, `ProviderError` if PBKDF2 fails or `InvalidArgument` if 16 derivations are reached.
 * @example
 * ```ts
 * function signer(pfx: Uint8Array, password: string) {
 *   return Pkcs12.identityAsync(pfx, password, Date.now() / 1000);
 * }
 * ```
 * @category inspection
 */
export const identityAsync: (bytes: Uint8Array, password: string | Redacted<string>, now: number, options?: AsyncOptions) => AsyncResult<Identity, CryptoError> =
  /* @__PURE__ */ Result.fn(async function* identityAsync(bytes: Uint8Array, password: string | Redacted<string>, now: number, options: AsyncOptions = {}) {
    return yield* withWebPbkdf2("Pkcs12.identity", options.provider, provider => identityReader(reader(provider))(bytes, password, now));
  });
