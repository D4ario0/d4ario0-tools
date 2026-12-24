/**
 * Read X.509 certificates in DER or PEM, verify their signatures, and create new ones.
 *
 * {@link parse} reads metadata and supported extensions without verifying the signature.
 * {@link verify} checks one signature against an issuer's key. Neither establishes trust: that
 * needs a chain to a trust anchor, validity checks and revocation. {@link create} signs a
 * self-signed or CA-issued certificate.
 *
 * @example
 * ```ts
 * import { X509 } from "@d4ario0/pki";
 *
 * async function checkSignature(pem: string, issuer: X509.Certificate) {
 *   const cert = X509.parse(pem);
 *   if (!cert.ok) return cert;
 *   return X509.verify(cert.value, issuer); // Ok(false) for a mismatch
 * }
 * ```
 * @module
 */
import { equals } from "@d4ario0/stdx/bytes";
import { Result } from "@d4ario0/stdx/result";
import { CryptoError } from "@d4ario0/stdx/crypto/crypto-error";
import { verifySigned, type SignatureCache } from "./_internal/signature.ts";
import { sequence, time } from "./_internal/asn1.ts";
import * as Der from "./Der.ts";
import * as Key from "./Key.ts";
import * as Pem from "./Pem.ts";
import { distinguishedName, extensions, invalid, reasons, usages, type Extensions } from "./_internal/extensions.ts";
import { extensionValues, keyId, name, settle, type Extensions as ExtensionOptions, type Name } from "./_internal/build.ts";
import { plan, type SignOptions } from "./_internal/sign.ts";
import { randomBytes } from "./_internal/primitives.ts";
import * as Asn1 from "./Asn1.ts";
import { fail } from "./_internal/crypto.ts";
import type { AsyncResult } from "@d4ario0/stdx/result";

export type { NameAttribute, Name, Extensions as ExtensionOptions } from "./_internal/build.ts";
export type { SignOptions, SignHash } from "./_internal/sign.ts";

/** Bits of the X.509 KeyUsage extension (RFC 5280, section 4.2.1.3), by name. */
export type KeyUsage = typeof usages[number];

/** Revocation reasons a CRL distribution point covers. */
export type RevocationReason = typeof reasons[number];

/**
 * Common ExtendedKeyUsage purposes, as OIDs to compare with {@link Certificate.extendedKeyUsage}.
 * @category configuration
 */
export const Purpose = Object.freeze({
  serverAuth: "1.3.6.1.5.5.7.3.1",
  clientAuth: "1.3.6.1.5.5.7.3.2",
  codeSigning: "1.3.6.1.5.5.7.3.3",
  emailProtection: "1.3.6.1.5.5.7.3.4",
  timeStamping: "1.3.6.1.5.5.7.3.8",
  ocspSigning: "1.3.6.1.5.5.7.3.9",
  any: "2.5.29.37.0",
} as const);

/**
 * A name from SubjectAltName, IssuerAltName, NameConstraints or another extension.
 * IP addresses are text: `"192.0.2.1"` or `"2001:db8::1"`, and in name constraints a range
 * such as `"10.0.0.0/8"`.
 */
export type GeneralName =
  | { readonly type: "dns"; readonly value: string }
  | { readonly type: "email"; readonly value: string }
  | { readonly type: "uri"; readonly value: string }
  | { readonly type: "ip"; readonly value: string }
  /** A distinguished name in RFC 2253 form, with its DER for exact comparison. */
  | { readonly type: "directory"; readonly value: string; readonly der: Uint8Array }
  | { readonly type: "registeredId"; readonly value: string }
  /** An otherName such as a Microsoft UPN. `value` is the DER of the inner value. */
  | { readonly type: "other"; readonly oid: string; readonly value: Uint8Array }
  /** x400Address and ediPartyName, which are kept as DER. */
  | { readonly type: "unsupported"; readonly der: Uint8Array };

/** An extension as written in the certificate. `value` is the DER inside the OCTET STRING. */
export interface Extension {
  /** Extension OID. */
  readonly oid: string;
  /** Whether a reader must understand the extension to use the certificate. */
  readonly critical: boolean;
  /** DER inside the extension's OCTET STRING. */
  readonly value: Uint8Array;
}

/** BasicConstraints (RFC 5280, section 4.2.1.9). */
export interface BasicConstraints {
  /** Whether the subject is a CA. */
  readonly ca: boolean;
  /** How many intermediate CAs may follow this one. Absent means no limit. */
  readonly pathLength?: number;
}

/** AuthorityKeyIdentifier (RFC 5280, section 4.2.1.1). */
export interface AuthorityKeyId {
  /** Matches the issuer's {@link Certificate.subjectKeyId}. */
  readonly keyId?: Uint8Array;
  /** Names of the issuer's issuer, rarely present. */
  readonly issuer?: readonly GeneralName[];
  /** Decimal serial number of the issuer's certificate. */
  readonly serialNumber?: string;
}

/** One CRLDistributionPoints entry (RFC 5280, section 4.2.1.13). */
export interface DistributionPoint {
  /** Where to fetch the CRL, usually one HTTP URI. */
  readonly fullName?: readonly GeneralName[];
  /** DER of the relative RDN (SET) when the point is relative to its issuer. */
  readonly relativeName?: Uint8Array;
  /** Absent when the CRL covers every reason. */
  readonly reasons?: readonly RevocationReason[];
  /** The CRL signer when it is not the certificate issuer. Indirect CRLs are unsupported. */
  readonly crlIssuer?: readonly GeneralName[];
}

/** AuthorityInfoAccess URIs (RFC 5280, section 4.2.2.1). */
export interface AuthorityInfoAccess {
  /** OCSP responders. */
  readonly ocsp: readonly string[];
  /** Where to download the issuer's certificate. */
  readonly caIssuers: readonly string[];
}

/** One CertificatePolicies entry with its certification practice statement URIs. */
export interface Policy {
  /** Policy OID. */
  readonly oid: string;
  /** Certification practice statement URIs. */
  readonly cps: readonly string[];
}

/** NameConstraints (RFC 5280, section 4.2.1.10). */
export interface NameConstraints {
  /** Names subordinate certificates must fall under, per name type. */
  readonly permitted: readonly GeneralName[];
  /** Names subordinate certificates must not fall under. */
  readonly excluded: readonly GeneralName[];
}

/** One QCStatements entry (ETSI EN 319 412-5). `info` is the DER of statementInfo. */
export interface QcStatement {
  /** Statement OID, such as id-etsi-qcs-QcCompliance. */
  readonly oid: string;
  /** DER of statementInfo, when present. */
  readonly info?: Uint8Array;
}

/**
 * Metadata read from a certificate. Nothing here has been verified.
 * Byte arrays are views into the parsed input. Copy them to keep them independently.
 */
export interface Certificate {
  /** Certificate version as written in documents (1, 2 or 3), not the encoded 0, 1 or 2. */
  readonly version: 1 | 2 | 3;
  /** Decimal, including serial numbers larger than a JavaScript safe integer. */
  readonly serialNumber: string;
  /** Distinguished names in RFC 2253 order. */
  readonly issuer: string;
  /** May be empty when the certificate identifies its subject in SubjectAltName. */
  readonly subject: string;
  /** DER of the issuer name, for exact comparison with an issuer's `subjectDer`. */
  readonly issuerDer: Uint8Array;
  /** DER of the subject name. */
  readonly subjectDer: Uint8Array;
  /** Inclusive validity bounds in Unix seconds. */
  readonly notBefore: number;
  /** Last second the certificate is valid. */
  readonly notAfter: number;
  /** Signature algorithm as a dotted OID, e.g. `"1.2.840.113549.1.1.11"` for sha256WithRSAEncryption. */
  readonly signatureAlgorithm: string;
  /** DER of the signature algorithm parameters, when present. */
  readonly signatureParameters?: Uint8Array;
  /** The signature bytes. ECDSA signatures are DER. */
  readonly signature: Uint8Array;
  /** DER of the signed TBSCertificate. */
  readonly tbs: Uint8Array;
  /** The complete certificate DER, as parsed. */
  readonly der: Uint8Array;
  /** Subject key algorithm, e.g. `"1.2.840.113549.1.1.1"` for rsaEncryption. */
  readonly publicKeyAlgorithm: string;
  /** Complete SubjectPublicKeyInfo DER. */
  readonly spki: Uint8Array;
  /** The subject key, absent for algorithms {@link Key} does not support (such as DSA or Ed448). */
  readonly publicKey?: Key.PublicKey;
  /** Every extension in certificate order, understood or not. */
  readonly extensions: readonly Extension[];
  /**
   * Critical extensions this module does not understand. RFC 5280 requires rejecting such a
   * certificate. Parsing keeps it so it can be inspected; signer selection skips it.
   */
  readonly unhandledCritical: readonly string[];
  /** Absent when the certificate does not specify KeyUsage. */
  readonly keyUsage?: readonly KeyUsage[];
  /** Purpose OIDs. See {@link Purpose}. Absent when unrestricted. */
  readonly extendedKeyUsage?: readonly string[];
  /** BasicConstraints: whether the subject is a CA, and its path length. */
  readonly basicConstraints?: BasicConstraints;
  /** SubjectAltName: the DNS names, IP addresses, emails and URIs the certificate is for. */
  readonly subjectAltName?: readonly GeneralName[];
  /** IssuerAltName. */
  readonly issuerAltName?: readonly GeneralName[];
  /** SubjectKeyIdentifier. */
  readonly subjectKeyId?: Uint8Array;
  /** AuthorityKeyIdentifier, to find the issuer's certificate. */
  readonly authorityKeyId?: AuthorityKeyId;
  /** CRLDistributionPoints: where to fetch CRLs. Never fetched by this package. */
  readonly crlDistributionPoints?: readonly DistributionPoint[];
  /** AuthorityInfoAccess: OCSP responders and issuer certificate URLs. */
  readonly authorityInfoAccess?: AuthorityInfoAccess;
  /** CertificatePolicies. */
  readonly policies?: readonly Policy[];
  /** NameConstraints that a CA places on certificates below it. */
  readonly nameConstraints?: NameConstraints;
  /** QCStatements of EU qualified certificates. */
  readonly qcStatements?: readonly QcStatement[];
  /** Whether KeyUsage permits document signing, independent of validity and trust. */
  readonly canSign: boolean;
}

const decode = Result.fn(function* (bytes: Uint8Array) {
  const root = yield* Der.parse(bytes);
  const [tbs, signatureId, signatureBits] = yield* sequence(root, 3);
  const [algorithmId, params] = yield* sequence(signatureId, 1, 2);
  const signatureAlgorithm = yield* Der.oid(algorithmId);
  const bits = yield* Der.bitString(signatureBits);
  if (!bits.bytes.length || bits.unusedBits) return Result.error(invalid("Invalid certificate signature"));
  const fields = yield* sequence(tbs, 6, 10);
  const start = fields[0].tag === 0xa0 ? 1 : 0;
  let version: Certificate["version"] = 1;
  if (start) {
    const v = yield* Der.explicit(fields[0], 0).flatMap(Der.integer);
    if (v !== 1n && v !== 2n) return Result.error(invalid("Invalid certificate version"));
    version = v === 1n ? 2 : 3;
  }
  if (fields.length < start + 6) return Result.error(invalid("Incomplete TBSCertificate"));
  const [serial, innerId, issuerName, validity, subjectName, spki, ...optional] = fields.slice(start);
  if (!equals(innerId.raw, signatureId.raw)) return Result.error(invalid("Signature algorithms disagree"));
  const number = yield* Der.integer(serial);
  if (number < 0n) return Result.error(invalid("Negative certificate serial number"));
  const issuer = yield* distinguishedName(issuerName, false);
  const subject = yield* distinguishedName(subjectName, true);
  const [from, to] = yield* sequence(validity, 2);
  const notBefore = yield* time(from);
  const notAfter = yield* time(to);
  if (notAfter < notBefore) return Result.error(invalid("Reversed certificate validity"));
  const [keyId] = yield* sequence(spki, 2);
  const publicKeyAlgorithm = yield* sequence(keyId, 1, 2).flatMap(([oid]) => Der.oid(oid));
  const key = Key.readPublic(spki.raw);
  if (!key.ok && key.error.reason._tag !== "UnsupportedAlgorithm")
    return Result.error(invalid("Invalid public key", key.error));
  let i = 0;
  // Issuer and subject unique IDs are IMPLICIT BIT STRINGs, in that order.
  if (version >= 2) {
    for (const tag of [0x81, 0x82]) {
      if (optional[i]?.tag !== tag) continue;
      const unique = optional[i++].content;
      const unused = unique[0];
      if (!unique.length || unused > 7 || (unique.length === 1 && unused !== 0) ||
        (unique[unique.length - 1] & ((1 << unused) - 1)) !== 0)
        return Result.error(invalid("Invalid unique identifier"));
    }
  }
  const extended = version === 3 && optional[i]?.tag === 0xa3
    ? yield* extensions(yield* Der.explicit(optional[i++], 3))
    : { extensions: [], unhandledCritical: [] };
  if (i !== optional.length) return Result.error(invalid("Unexpected TBSCertificate field"));
  const { keyUsage } = extended as Extensions;
  const canSign = !keyUsage || keyUsage.includes("digitalSignature") || keyUsage.includes("nonRepudiation");
  const certificate: Certificate = {
    version, serialNumber: number.toString(), issuer, subject,
    issuerDer: issuerName.raw, subjectDer: subjectName.raw, notBefore, notAfter,
    signatureAlgorithm, ...(params ? { signatureParameters: params.raw } : {}),
    signature: bits.bytes, tbs: tbs.raw, der: root.raw, publicKeyAlgorithm, spki: spki.raw,
    ...(key.ok ? { publicKey: key.value } : {}), ...extended, canSign,
  };
  return Result.ok(certificate);
});

/**
 * Read one DER certificate or PEM CERTIFICATE block. Extensions this module understands are
 * parsed into fields. Unknown extensions are kept in `extensions`, and unknown critical ones are
 * listed in `unhandledCritical`.
 *
 * @param input - DER bytes, or PEM text holding exactly one `CERTIFICATE` block. Text around the
 *   block is ignored.
 * @returns The certificate metadata, or a CryptoError with kind `InvalidCertificate` when the
 *   PEM, DER, certificate structure, public key or a known extension is invalid.
 * @example
 * ```ts
 * function isCA(der: Uint8Array) {
 *   return X509.parse(der).map(cert => cert.basicConstraints?.ca === true);
 * }
 * ```
 * @category parsing
 */
export const parse: (input: Uint8Array | string) => Result<Certificate, CryptoError> = /* @__PURE__ */ Result.fn(function* parse(input: Uint8Array | string) {
  if (typeof input === "string") {
    const decoded = Pem.decode(input, "CERTIFICATE");
    if (!decoded.ok) return yield* Result.error(invalid(decoded.error.message, decoded.error));
    input = decoded.value;
  }
  return yield* decode(input).mapError(error => error instanceof CryptoError ? error : invalid(error.message, error));
});

/** Options for {@link verify}. */
export interface VerifyOptions {
  /** Accept SHA-1 RSA signatures, which are forgeable. Only for checking old archives. */
  readonly allowSha1?: boolean;
  /** Web Crypto provider for RSA, and for ECDSA with `ecdsa: "web"`. Defaults to `globalThis.crypto`. */
  readonly provider?: Crypto;
  /**
   * Where to verify ECDSA: `"sync"` (default) in pure TypeScript, or `"web"` through Web Crypto,
   * which is native and much faster on Workers. Both accept and reject the same signatures.
   */
  readonly ecdsa?: "sync" | "web";
  /** Remember valid signatures across calls. See {@link signatureCache}. */
  readonly cache?: SignatureCache;
}

export { signatureCache, type SignatureCache, type CacheOptions } from "./_internal/signature.ts";

/**
 * Check that `issuer`'s key signed `certificate`. Supports RSA PKCS#1 v1.5 and RSA-PSS (through
 * Web Crypto) and ECDSA and Ed25519 (in pure TypeScript). Only the signature is checked: the
 * issuer's name, KeyUsage, validity and trust are the caller's to check, or a chain validator's.
 *
 * @param certificate - The certificate to check.
 * @param issuer - The issuing certificate, or its public key.
 * @returns Ok(true) for a valid signature and Ok(false) for a mismatch. Fails with
 *   `UnsupportedAlgorithm` for other algorithms and for SHA-1 unless allowed, and `InvalidKey`
 *   when the issuer key cannot make this kind of signature.
 * @example
 * ```ts
 * async function signedBy(leaf: X509.Certificate, issuer: X509.Certificate) {
 *   const valid = await X509.verify(leaf, issuer);
 *   return valid.ok && valid.value;
 * }
 * ```
 * @category verification
 */
export function verify(certificate: Certificate, issuer: Certificate | Key.PublicKey, options: VerifyOptions = {}) {
  return verifySigned("X509.verify", certificate, issuer, options);
}

/** What to put in a new certificate. See {@link create}. */
export interface CreateOptions extends ExtensionOptions {
  /** May be empty (`[]`) only with a SubjectAltName, which is then written critical. */
  readonly subject: Name;
  /** The subject key. Defaults to the signing key's public key, for a self-signed certificate. */
  readonly publicKey?: Key.PublicKey;
  /** First valid second, in Unix seconds. */
  readonly notBefore: number;
  /** Last valid second, in Unix seconds. */
  readonly notAfter: number;
  /** Positive, at most 20 bytes. Defaults to 159 random bits, as CA/Browser Forum rules expect. */
  readonly serialNumber?: bigint;
  /** SubjectKeyIdentifier. Defaults to the SHA-1 of the subject key bits (RFC 5280, method 1). */
  readonly subjectKeyId?: Uint8Array;
  /** Signature digest and scheme. Defaults follow the signing key. */
  readonly signature?: SignOptions;
}

/** The signer of a new certificate. Omit `certificate` to self-sign with `key`. */
export interface Issuer {
  /** The signing private key. */
  readonly key: Key.PrivateKey;
  /** The CA certificate that belongs to `key`. */
  readonly certificate?: Certificate;
}

const serial = /* @__PURE__ */ Result.fn(function* serial(operation: string, value: bigint | undefined) {
  if (value === undefined) return yield* randomBytes(20).map(bytes => {
    bytes[0] = (bytes[0] & 0x7f) | 0x40;
    return bytes.reduce((n, byte) => (n << 8n) | BigInt(byte), 0n);
  }).mapError(cause => cause instanceof CryptoError ? cause : new CryptoError({ operation, cause, message: `${operation}: ${cause.message}` }));
  if (typeof value !== "bigint" || value < 1n || value >= 1n << 159n)
    return yield* fail(operation, "InvalidArgument", "Serial numbers are positive and at most 20 bytes");
  return value;
});

const seconds = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= -631152000 && (value as number) <= 253402300799;

/**
 * Create and sign an X.509 v3 certificate: a self-signed root, or a certificate issued by a
 * small internal CA. RSA (PKCS#1 v1.5 or PSS, through Web Crypto), RSA-PSS, ECDSA and Ed25519
 * keys can sign. SHA-1 is never used.
 *
 * SubjectKeyIdentifier and AuthorityKeyIdentifier are added automatically. The issuer must be a
 * CA whose KeyUsage, if present, allows `keyCertSign`, and whose path length allows another CA.
 * The result is parsed and its signature verified before it is returned.
 *
 * This signs whatever it is given. Verify a CSR with `Csr.verify` and decide which of its names
 * and extensions to copy before issuing.
 *
 * @param options - Subject, key, validity and extensions.
 * @param issuer - The signing key, and the CA certificate unless self-signing.
 * @returns The DER certificate. Fails with `InvalidArgument` for invalid fields, `InvalidKey`
 *   when the key does not belong to the issuer or cannot sign, `InvalidCertificate` when the
 *   issuer is not allowed to issue, and `UnsupportedAlgorithm` for X25519 signers.
 * @example
 * ```ts
 * async function issueRoot(key: Key.PrivateKey) {
 *   const now = Math.floor(Date.now() / 1000);
 *   return X509.create({
 *     subject: [{ type: "CN", value: "Example Root" }],
 *     notBefore: now, notAfter: now + 365 * 86400,
 *     basicConstraints: { ca: true }, keyUsage: ["keyCertSign", "cRLSign"],
 *   }, { key });
 * }
 * ```
 * @category construction
 */
export const create: (options: CreateOptions, issuer: Issuer) => AsyncResult<Uint8Array<ArrayBuffer>, CryptoError> = /* @__PURE__ */ Result.fn(async function* create(options: CreateOptions, issuer: Issuer) {
  const operation = "X509.create";
  if (!options || !issuer?.key?.publicKey) return fail(operation, "InvalidArgument", "Expected options and a signing key");
  const { key, certificate: ca } = issuer;
  const subjectKey = options.publicKey ?? key.publicKey;
  if (ca) {
    if (!ca.publicKey || !Key.matches(ca.publicKey, key.publicKey))
      return fail(operation, "InvalidKey", "Signing key does not belong to the issuer certificate");
    if (!ca.basicConstraints?.ca || (ca.keyUsage && !ca.keyUsage.includes("keyCertSign")))
      return fail(operation, "InvalidCertificate", "Issuer is not a CA allowed to sign certificates");
    if (options.basicConstraints?.ca && ca.basicConstraints.pathLength === 0)
      return fail(operation, "InvalidCertificate", "Issuer path length forbids another CA");
  } else if (!Key.matches(subjectKey, key.publicKey)) {
    return fail(operation, "InvalidKey", "Self-signed certificates use the signing key's public key");
  }
  const { notBefore, notAfter } = options;
  if (!seconds(notBefore) || !seconds(notAfter) || notAfter < notBefore)
    return fail(operation, "InvalidArgument", "Validity must be whole Unix seconds in years 1950 to 9999, in order");
  const number = yield* serial(operation, options.serialNumber);
  const signer = yield* plan(operation, key, options.signature);
  const spki = yield* Key.toSpki(subjectKey);
  const subject = yield* name(operation, options.subject);
  const subjectDer = yield* settle(operation, Der.encode(subject));
  const emptySubject = subjectDer.length === 2;
  const ski = options.subjectKeyId ?? (yield* settle(operation, keyId(spki)));
  if (!(ski instanceof Uint8Array) || !ski.length) return fail(operation, "InvalidArgument", "Invalid subjectKeyId");
  const aki = ca ? ca.subjectKeyId ?? (yield* settle(operation, keyId(ca.spki))) : ski;
  const identifiers = [
    { oid: "2.5.29.14", critical: false, value: yield* settle(operation, Der.encode(Asn1.octetString(ski))) },
    { oid: "2.5.29.35", critical: false, value: yield* settle(operation, Der.encode(Asn1.sequence(Asn1.implicit(0, Asn1.octetString(aki))))) },
  ];
  const list = yield* settle(operation, extensionValues(operation, options, emptySubject, identifiers));
  const tbs = yield* settle(operation, Der.encode(Asn1.sequence(
    Asn1.explicit(0, Asn1.integer(2)), Asn1.integer(number), signer.algorithm,
    ca ? Asn1.raw(ca.subjectDer) : subject,
    Asn1.sequence(Asn1.time(notBefore), Asn1.time(notAfter)),
    subject, Asn1.raw(spki), Asn1.explicit(3, Asn1.sequence(...list)))));
  const signature = yield* await signer.sign(tbs);
  const der = yield* settle(operation, Der.encode(Asn1.sequence(Asn1.raw(tbs), signer.algorithm, Asn1.bitString(signature))));
  // Read back what was written and check the signature, so a fault or bug cannot leak out.
  const written = yield* parse(der);
  const valid = yield* await verifySigned(operation, written, key.publicKey, {
    ...(options.signature?.provider ? { provider: options.signature.provider } : {}),
  });
  return valid ? Result.ok(der) : fail(operation, "ProviderError", "The new signature does not verify");
});
