import { Result } from "@d4ario0/stdx/Result";
import * as Hex from "@d4ario0/stdx/Encoding/Hex";
import type { Redacted } from "@d4ario0/stdx/Logging/Redacted";
import type { CryptoError } from "@d4ario0/stdx/Crypto/CryptoError";
import { fail } from "../_internal/crypto.ts";
import * as Key from "../Key.ts";
import * as X509 from "../X509.ts";
import type { Contents } from "./pkcs12.ts";

/** A signing key with its matching certificate, chosen from a PFX. */
export interface Identity {
  /** Unencrypted PKCS#8. Zero it when done. */
  readonly privateKeyPkcs8: Uint8Array;
  /** DER of the signing certificate. */
  readonly certificateDer: Uint8Array;
  /** RSA, RSA-PSS, EC or Ed25519. */
  readonly publicKey: Key.PublicKey;
  /** Issuer distinguished name in RFC 2253 order. */
  readonly issuerName: string;
  /** Decimal serial number. */
  readonly serialNumber: string;
  /** First valid second, in Unix seconds. */
  readonly notBefore: number;
  /** Last valid second, in Unix seconds. */
  readonly notAfter: number;
}

const operation = "Pkcs12.identity";
const invalidTime = () => fail(operation, "InvalidArgument", "Expected finite Unix seconds");

/** One string per key pair. RSA and RSA-PSS keys with the same modulus are the same pair. */
function identifier(key: Key.PublicKey) {
  switch (key.type) {
    case "RSA":
    case "RSA-PSS": return "RSA:" + Hex.encode(key.modulus) + ":" + Hex.encode(key.exponent);
    case "EC": return "EC:" + key.curve + ":" + Hex.encode(key.point);
    case "Ed25519": return "Ed25519:" + Hex.encode(key.key);
    default: return undefined; // X25519 cannot sign.
  }
}

/**
 * Choose the one signing identity in bags already read with `parse`, by the rules of `identity`.
 * Returned bytes are independent copies of the supplied bags.
 *
 * @param now - Unix seconds at which the certificate must be valid.
 * @returns The identity, or a CryptoError: `InvalidKey` without a supported signing key,
 *   `InvalidCertificate` when no single valid signing certificate matches, and
 *   `InvalidArgument` for a non-finite time.
 * @example
 * ```ts
 * function select(pfx: Uint8Array, password: string) {
 *   return Pkcs12.parse(pfx, password).flatMap(bags => Pkcs12.selectIdentity(bags, Date.now() / 1000));
 * }
 * ```
 * @category inspection
 */
export const selectIdentity: (contents: Contents, now: number) => Result<Identity, CryptoError> = /* @__PURE__ */ Result.fn(function* selectIdentity(contents: Contents, now: number) {
  if (!Number.isFinite(now)) return yield* invalidTime();
  const keys = new Map<string, Uint8Array>();
  for (const bag of contents.keys) {
    const read = Key.readPrivate(bag.value);
    if (!read.ok) {
      if (read.error.reason._tag === "UnsupportedAlgorithm") continue;
      return yield* read;
    }
    read.value.secret.fill(0);
    const id = identifier(read.value.publicKey);
    if (!id) continue;
    if (keys.has(id)) return yield* fail(operation, "InvalidKey", "Duplicate private key");
    keys.set(id, bag.value);
  }
  if (!keys.size) return yield* fail(operation, "InvalidKey", "No supported signing key");
  let match: Identity | undefined;
  for (const bag of contents.certificates) {
    const cert = yield* X509.parse(bag.value);
    if (!cert.publicKey || !cert.canSign || cert.unhandledCritical.length) continue;
    const id = identifier(cert.publicKey);
    const key = id && keys.get(id);
    if (!key) continue;
    if (match) return yield* fail(operation, "InvalidCertificate", "Ambiguous signing identity");
    match = {
      privateKeyPkcs8: key, certificateDer: bag.value, publicKey: cert.publicKey,
      issuerName: cert.issuer, serialNumber: cert.serialNumber,
      notBefore: cert.notBefore, notAfter: cert.notAfter,
    };
  }
  if (!match) return yield* fail(operation, "InvalidCertificate", "No matching signing certificate");
  if (now < match.notBefore) return yield* fail(operation, "InvalidCertificate", "Certificate is not yet valid");
  if (now > match.notAfter) return yield* fail(operation, "InvalidCertificate", "Certificate expired");
  return {
    ...match,
    privateKeyPkcs8: new Uint8Array(match.privateKeyPkcs8),
    certificateDer: new Uint8Array(match.certificateDer),
  };
});

export function identityReader(read: (bytes: Uint8Array, password: string | Redacted<string>) => Result<Contents, CryptoError>) {
  return (bytes: Uint8Array, password: string | Redacted<string>, now: number): Result<Identity, CryptoError> => {
    if (!Number.isFinite(now)) return invalidTime();
    return read(bytes, password).flatMap(contents => {
      try {
        return selectIdentity(contents, now);
      } finally {
        for (const key of contents.keys) key.value.fill(0);
      }
    });
  };
}
