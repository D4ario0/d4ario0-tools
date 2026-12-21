/**
 * Sign and verify CMS SignedData (RFC 5652): attached and detached (`.p7s`) signatures, CAdES-BES
 * signed attributes, and certificate bundles (`.p7b`).
 *
 * {@link verify} checks that each signer's certificate signed the content. It does not decide
 * whether to trust that certificate: pass it to `Chain.validate` with the bundled certificates
 * as intermediates and your own trust anchors.
 *
 * @example
 * ```ts
 * import { Cms } from "@d4ario0/pki";
 *
 * async function checkDetached(p7s: Uint8Array, content: Uint8Array) {
 *   const signed = Cms.parse(p7s);
 *   if (!signed.ok) return signed;
 *   return Cms.verify(signed.value, { content }); // Signers still need a trust check.
 * }
 * ```
 * @module
 */
import * as Arr from "@d4ario0/stdx/Arr";
import { equals } from "@d4ario0/stdx/Bytes";
import * as Hex from "@d4ario0/stdx/Encoding/Hex";
import * as Obj from "@d4ario0/stdx/Obj";
import * as Utf8 from "@d4ario0/stdx/Encoding/Utf8";
import { Result, type AsyncResult } from "@d4ario0/stdx/Result";
import { TaggedError } from "@d4ario0/stdx/Data/TaggedErrors";
import type { CryptoError } from "@d4ario0/stdx/Crypto/CryptoError";
import * as Asn1 from "./Asn1.ts";
import * as Der from "./Der.ts";
import * as Key from "./Key.ts";
import * as Pem from "./Pem.ts";
import * as X509 from "./X509.ts";
import { sequence, time } from "./_internal/asn1.ts";
import { Oid } from "./_internal/oid.ts";
import { sha1, sha256, sha384, sha512, type Hasher } from "./_internal/primitives.ts";
import { hashOids, type Hash } from "./_internal/pss.ts";
import { sameName } from "./_internal/revocation.ts";
import { plan, type SignOptions as SignatureOptions } from "./_internal/sign.ts";
import { verifySigned } from "./_internal/signature.ts";

/**
 * Why a CMS operation failed.
 * @category errors
 */
export class CmsError extends TaggedError("Cms.CmsError")<{
  message: string;
  /**
   * - `Malformed`: not a valid SignedData structure.
   * - `Unsupported`: an algorithm, version or structure this module does not handle.
   * - `InvalidArgument`: invalid options, or detached content missing or given twice.
   * - `InvalidKey`: the key cannot sign, does not match its certificate, or the certificate's
   *   KeyUsage forbids signing.
   * - `CertificateNotFound`: no certificate matches a signer identifier.
   * - `ContentType`: the contentType attribute disagrees with the content.
   * - `Digest`: the messageDigest attribute does not match the content.
   * - `SigningCertificate`: the ESS signing certificate attribute names another certificate,
   *   or is missing when required.
   * - `Signature`: a signature does not verify.
   */
  reason:
    | "Malformed"
    | "Unsupported"
    | "InvalidArgument"
    | "InvalidKey"
    | "CertificateNotFound"
    | "ContentType"
    | "Digest"
    | "SigningCertificate"
    | "Signature";
  cause?: unknown;
}> {}

/** How a signer names its certificate. */
export type SignerId =
  | {
      readonly type: "issuerAndSerialNumber";
      readonly issuerDer: Uint8Array;
      readonly serialNumber: string;
    }
  | { readonly type: "subjectKeyIdentifier"; readonly keyId: Uint8Array };

/** One parsed, unverified SignerInfo. Byte arrays are views into the parsed input. */
export interface SignerInfo {
  /** How the signer names its certificate. */
  readonly id: SignerId;
  /** Digest OID, such as SHA-256 `2.16.840.1.101.3.4.2.1`. */
  readonly digestAlgorithm: string;
  /** The `[0]` signed attributes as signed: a DER SET OF Attribute. Absent when the content is signed directly. */
  readonly signedAttributes?: Uint8Array;
  /** Signed attributes by OID, each with the DER of its values. */
  readonly attributes: ReadonlyMap<string, readonly Uint8Array[]>;
  /** signingTime in Unix seconds, when present. Claimed by the signer, not proven. */
  readonly signingTime?: number;
  /** Signature algorithm OID. `rsaEncryption` and `ecPublicKey` take their digest from `digestAlgorithm`. */
  readonly signatureAlgorithm: string;
  /** DER of the algorithm parameters, for RSA-PSS. */
  readonly signatureParameters?: Uint8Array;
  /** The signature over the signed attributes, or over the content when there are none. */
  readonly signature: Uint8Array;
  /** DER of the `[1]` unsigned attributes, such as a timestamp token. */
  readonly unsignedAttributes?: Uint8Array;
}

/** A parsed, unverified SignedData. */
export interface SignedData {
  /** CMSVersion: 1 for id-data with issuer-and-serial signers, 3 or more otherwise. */
  readonly version: number;
  /** The encapsulated content type OID, usually id-data. */
  readonly contentType: string;
  /** The encapsulated content. Absent for a detached signature or a certificate bundle. */
  readonly content?: Uint8Array;
  /** Bundled X.509 certificates, in file order. Other certificate formats are skipped. */
  readonly certificates: readonly X509.Certificate[];
  /** DER of bundled CRLs, for `Crl.parse`. */
  readonly crls: readonly Uint8Array[];
  /** Every SignerInfo, unverified. Empty for a certificate bundle. */
  readonly signers: readonly SignerInfo[];
}

/** A signer whose signature verified. */
export interface Signer {
  /** The certificate whose key made the signature. Not yet trusted. */
  readonly certificate: X509.Certificate;
  /** The SignerInfo that verified. */
  readonly info: SignerInfo;
  /** signingTime in Unix seconds, as claimed by the signer. */
  readonly signingTime?: number;
}

/** Options for {@link verify}. */
export interface VerifyOptions {
  /** The content of a detached signature. Must be absent when the SignedData carries it. */
  readonly content?: Uint8Array | string;
  /** More certificates to search for signers, besides the bundled ones. */
  readonly certificates?: readonly X509.Certificate[];
  /** Require the ESS signing certificate attribute, as CAdES-BES does. */
  readonly cades?: boolean;
  /** Accept SHA-1 digests and RSA signatures, for old archives only. */
  readonly allowSha1?: boolean;
  /** Web Crypto provider for RSA. Defaults to `globalThis.crypto`. */
  readonly provider?: Crypto;
  /** Verify ECDSA in `"sync"` TypeScript (default) or through `"web"` Crypto. */
  readonly ecdsa?: "sync" | "web";
  /** A shared `X509.signatureCache`. */
  readonly cache?: X509.SignatureCache;
}

/** One signer for {@link sign}. */
export interface SignerKey {
  /** The private key that signs. */
  readonly key: Key.PrivateKey;
  /** The signer's certificate, which must match `key`. */
  readonly certificate: X509.Certificate;
}

/** Options for {@link sign}. */
export interface SignOptions {
  /** Leave the content out, for a `.p7s` next to the file. Defaults to `false`. */
  readonly detached?: boolean;
  /** More certificates to bundle, usually the chain. Signer certificates are always bundled. */
  readonly certificates?: readonly X509.Certificate[];
  /** Unix seconds for the signingTime attribute. Defaults to now. `false` leaves it out. */
  readonly signingTime?: number | false;
  /** Encapsulated content type OID. Defaults to id-data. */
  readonly contentType?: string;
  /** Signature digest and scheme. Defaults follow each key. */
  readonly signature?: SignatureOptions;
}

type Failure = Der.MalformedDer | CmsError;
const fail = (
  reason: CmsError["reason"],
  message: string,
  cause?: unknown,
): Result<never, CmsError> => Result.error(new CmsError({ reason, message, cause }));
const fromCrypto = (cause: CryptoError) =>
  new CmsError({
    reason:
      cause.reason._tag === "InvalidKey"
        ? "InvalidKey"
        : cause.reason._tag === "UnsupportedAlgorithm"
          ? "Unsupported"
          : "InvalidArgument",
    message: cause.message,
    cause,
  });
const settle = <T>(result: Result<T, Failure | Der.InvalidValue>): Result<T, CmsError> => {
  if (result.ok) return result;
  const error: Failure | Der.InvalidValue = result.error;
  return Result.error(
    error instanceof CmsError
      ? error
      : new CmsError({
          reason: error instanceof Der.MalformedDer ? "Malformed" : "InvalidArgument",
          message: error.message,
          cause: error,
        }),
  );
};

const digests = new Map<string, { hash: Hash; hasher: Hasher }>([
  [Oid.sha1, { hash: "SHA-1", hasher: sha1 }],
  [Oid.sha256, { hash: "SHA-256", hasher: sha256 }],
  [Oid.sha384, { hash: "SHA-384", hasher: sha384 }],
  [Oid.sha512, { hash: "SHA-512", hasher: sha512 }],
]);
const rsaOids: Record<Hash, string> = {
  "SHA-1": Oid.sha1WithRsa,
  "SHA-256": Oid.sha256WithRsa,
  "SHA-384": Oid.sha384WithRsa,
  "SHA-512": Oid.sha512WithRsa,
};
const ecdsaOids: Record<Hash, string> = {
  "SHA-1": Oid.ecdsaSha1,
  "SHA-256": Oid.ecdsaSha256,
  "SHA-384": Oid.ecdsaSha384,
  "SHA-512": Oid.ecdsaSha512,
};
const MAX_SIGNERS = 16;

const signerInfo = Result.fn(function* (element: Der.Element) {
  const [version, sid, digestId, ...rest] = yield* sequence(element, 5, 7);
  const v = yield* Der.integer(version);
  let id: SignerId;
  if (v === 1n && sid.tag === 0x30) {
    const [issuer, serial] = yield* sequence(sid, 2);
    if (issuer.tag !== 0x30)
      return Result.error(
        new Der.MalformedDer({ offset: issuer.offset, message: "Expected issuer Name" }),
      );
    id = {
      type: "issuerAndSerialNumber",
      issuerDer: issuer.raw,
      serialNumber: (yield* Der.integer(serial)).toString(),
    };
  } else if (v === 3n && sid.tag === 0x80) {
    id = { type: "subjectKeyIdentifier", keyId: sid.content };
  } else return fail("Unsupported", "Unsupported SignerInfo version or identifier");
  const [digestOid] = yield* sequence(digestId, 1, 2);
  const digestAlgorithm = yield* Der.oid(digestOid);
  let i = 0,
    signedAttributes: Uint8Array | undefined,
    signingTime: number | undefined;
  const attributes = new Map<string, Uint8Array[]>();
  if (rest[i]?.tag === 0xa0) {
    const field = rest[i++];
    const set = new Uint8Array(field.raw);
    set[0] = 0x31;
    signedAttributes = set;
    for (const attribute of yield* Der.children(field)) {
      const [type, values] = yield* sequence(attribute, 2);
      const oid = yield* Der.oid(type);
      if (values.tag !== 0x31 || attributes.has(oid))
        return fail("Malformed", "Invalid signed attribute " + oid);
      const list = yield* Der.children(values);
      if (!list.length) return fail("Malformed", "Empty signed attribute " + oid);
      attributes.set(
        oid,
        list.map((value) => value.raw),
      );
      if (oid === Oid.signingTime) {
        if (list.length !== 1) return fail("Malformed", "Expected one signingTime");
        signingTime = yield* time(list[0]);
      }
    }
  }
  const [algorithm, signatureField, unsigned] = rest.slice(i);
  if (!algorithm || !signatureField || rest.length - i > 3 || (unsigned && unsigned.tag !== 0xa1))
    return fail("Malformed", "Invalid SignerInfo");
  const [algorithmOid, params] = yield* sequence(algorithm, 1, 2);
  const signature = yield* Der.octets(signatureField);
  if (!signature.length) return fail("Malformed", "Empty signature");
  const info: SignerInfo = {
    id,
    digestAlgorithm,
    attributes,
    signatureAlgorithm: yield* Der.oid(algorithmOid),
    signature,
    ...(signedAttributes ? { signedAttributes } : {}),
    ...(signingTime === undefined ? {} : { signingTime }),
    ...(params && params.tag !== 5 ? { signatureParameters: params.raw } : {}),
    ...(unsigned ? { unsignedAttributes: unsigned.raw } : {}),
  };
  return Result.ok(info);
});

const decode = Result.fn(function* (bytes: Uint8Array) {
  const root = yield* Der.parse(bytes, { encoding: "ber" });
  const [type, wrapper] = yield* sequence(root, 2);
  if ((yield* Der.oid(type)) !== Oid.signedData)
    return fail("Unsupported", "Expected CMS SignedData");
  const signed = yield* Der.explicit(wrapper, 0);
  const [version, digestSet, encapsulated, ...rest] = yield* sequence(signed, 4, 6);
  const v = Number(yield* Der.integer(version));
  if (![1, 3, 4, 5].includes(v))
    return fail("Unsupported", "Unsupported SignedData version " + v);
  if (digestSet.tag !== 0x31) return fail("Malformed", "Expected digestAlgorithms SET");
  const [eType, eContent] = yield* sequence(encapsulated, 1, 2);
  const contentType = yield* Der.oid(eType);
  const content = eContent ? yield* Der.explicit(eContent, 0).flatMap(Der.octets) : undefined;
  let i = 0;
  const certificates: X509.Certificate[] = [],
    crls: Uint8Array[] = [];
  if (rest[i]?.tag === 0xa0) {
    const choices = (yield* Der.children(rest[i++])).filter((choice) => choice.tag === 0x30);
    certificates.push(
      ...(yield* Arr.traverse(choices, (choice) =>
        X509.parse(choice.raw).mapError(
          (cause) =>
            new CmsError({ reason: "Malformed", message: "Invalid bundled certificate", cause }),
        ),
      )),
    );
  }
  if (rest[i]?.tag === 0xa1)
    for (const crl of yield* Der.children(rest[i++])) if (crl.tag === 0x30) crls.push(crl.raw);
  const signerSet = rest[i++];
  if (!signerSet || signerSet.tag !== 0x31 || i !== rest.length)
    return fail("Malformed", "Expected signerInfos SET");
  const entries = yield* Der.children(signerSet);
  if (entries.length > MAX_SIGNERS) return fail("Unsupported", "More than 16 signers");
  const signers = yield* Arr.traverse(entries, (entry) => signerInfo(entry));
  return Result.ok({
    version: v,
    contentType,
    ...(content ? { content } : {}),
    certificates,
    crls,
    signers,
  });
});

const labels = ["CMS", "PKCS7", "PKCS #7 SIGNED DATA"];

/**
 * Read a CMS ContentInfo holding SignedData, in DER, BER or PEM: an attached or detached
 * signature, or a `.p7b` certificate bundle. Nothing is verified.
 *
 * @param input - Bytes, or PEM text with one `CMS`, `PKCS7` or `PKCS #7 SIGNED DATA` block.
 * @returns The SignedData, or a CmsError with reason `Malformed` or `Unsupported`.
 * @example
 * ```ts
 * function certificates(p7b: Uint8Array) {
 *   return Cms.parse(p7b).map(bundle => bundle.certificates);
 * }
 * ```
 * @category parsing
 */
export const parse: (input: Uint8Array | string) => Result<SignedData, CmsError> = /* @__PURE__ */ Result.fn(function* parse(
  input: Uint8Array | string,
) {
  if (typeof input === "string") {
    const blocks = Pem.decodeAll(input);
    if (!blocks.ok) return yield* fail("Malformed", blocks.error.message, blocks.error);
    const found = blocks.value.filter((block) => labels.includes(block.label));
    if (found.length !== 1) return yield* fail("Malformed", "Expected one CMS or PKCS7 block");
    input = found[0].bytes;
  }
  if (input.length > 64 * 1024 * 1024)
    return yield* fail("InvalidArgument", "CMS input larger than 64 MiB");
  return yield* settle(decode(input));
});

function findCertificate(id: SignerId, pool: readonly X509.Certificate[]) {
  const matches = pool.filter((cert) =>
    id.type === "subjectKeyIdentifier"
      ? cert.subjectKeyId !== undefined && equals(cert.subjectKeyId, id.keyId)
      : cert.serialNumber === id.serialNumber && sameName(cert.issuerDer, id.issuerDer),
  );
  const unique = Arr.uniqueBy(matches, (cert) => Hex.encode(cert.der));
  return unique.length === 1
    ? Result.ok(unique[0])
    : fail(
        "CertificateNotFound",
        unique.length ? "Several certificates match a signer" : "No certificate matches a signer",
      );
}

function single(info: SignerInfo, oid: string) {
  const values = info.attributes.get(oid);
  return values?.length === 1
    ? Result.ok(values[0])
    : fail("Malformed", "Expected one value for attribute " + oid);
}

/** Check an ESS SigningCertificate (v1, SHA-1) or SigningCertificateV2 attribute against `cert`. */
const essCheck = Result.fn(function* (info: SignerInfo, cert: X509.Certificate, required: boolean) {
  const v2 = info.attributes.has(Oid.signingCertificateV2);
  const oid = v2 ? Oid.signingCertificateV2 : Oid.signingCertificate;
  if (!info.attributes.has(oid))
    return required
      ? fail("SigningCertificate", "Missing ESS signing certificate")
      : Result.ok(undefined);
  const value = yield* Der.parse(yield* single(info, oid));
  const [ids] = yield* sequence(value, 1, 2);
  const [first] = yield* sequence(ids, 1, Infinity);
  const fields = yield* sequence(first, 1, 3);
  let hasher: Hasher = v2 ? sha256 : sha1,
    i = 0;
  if (v2 && fields[0].tag === 0x30) {
    const [hashOid] = yield* sequence(fields[i++], 1, 2);
    const digest = digests.get(yield* Der.oid(hashOid));
    if (!digest) return fail("Unsupported", "Unsupported ESS certificate hash");
    hasher = digest.hasher;
  }
  if (!fields[i]) return fail("Malformed", "Missing ESS certificate hash");
  const hash = yield* Der.octets(fields[i++]);
  if (!equals(hash, hasher(cert.der)))
    return fail("SigningCertificate", "ESS signing certificate names another certificate");
  if (fields[i]) {
    const [, serial] = yield* sequence(fields[i], 2);
    if ((yield* Der.integer(serial)).toString() !== cert.serialNumber)
      return fail("SigningCertificate", "ESS issuer serial names another certificate");
  }
  return Result.ok(undefined);
});

type VerifyContext = {
  signed: SignedData;
  content: Uint8Array;
  pool: readonly X509.Certificate[];
  options: VerifyOptions;
  verifyOptions: Parameters<typeof verifySigned>[3];
};

// Many signers write the key algorithm and leave the digest to digestAlgorithm.
const signatureOid = (info: SignerInfo, hash: Hash) =>
  info.signatureAlgorithm === Oid.rsaEncryption
    ? rsaOids[hash]
    : info.signatureAlgorithm === Oid.ecPublicKey
      ? ecdsaOids[hash]
      : info.signatureAlgorithm;

const verifySigner = Result.fn(async function* (
  info: SignerInfo,
  { signed, content, pool, options, verifyOptions }: VerifyContext,
) {
  const cert = yield* findCertificate(info.id, pool);
  if (!cert.canSign) return fail("InvalidKey", "Signer certificate KeyUsage does not allow signing");
  const digest = digests.get(info.digestAlgorithm);
  if (!digest) return fail("Unsupported", "Unsupported digest " + info.digestAlgorithm);
  if (digest.hash === "SHA-1" && !options.allowSha1)
    return fail("Unsupported", "SHA-1 digests are not accepted");
  let message = content;
  if (info.signedAttributes) {
    const type = yield* settle(single(info, Oid.contentType).flatMap(Der.parse).flatMap(Der.oid));
    if (type !== signed.contentType)
      return fail("ContentType", "contentType attribute disagrees with the content");
    const expected = yield* settle(
      single(info, Oid.messageDigest).flatMap(Der.parse).flatMap(Der.octets),
    );
    if (!equals(expected, digest.hasher(content)))
      return fail("Digest", "Content does not match messageDigest");
    yield* settle(essCheck(info, cert, !!options.cades));
    message = info.signedAttributes;
  } else if (signed.contentType !== Oid.data || options.cades) {
    return fail(
      "Unsupported",
      "Signatures without signed attributes need id-data content and no CAdES",
    );
  }
  const valid = yield* verifySigned(
    "Cms.verify",
    {
      signatureAlgorithm: signatureOid(info, digest.hash),
      signature: info.signature,
      tbs: message,
      ...Obj.compact({ signatureParameters: info.signatureParameters }),
    },
    cert,
    verifyOptions,
  ).mapError(fromCrypto);
  if (!valid) return fail("Signature", "Signature does not verify");
  return Result.ok<Signer>({
    certificate: cert,
    info,
    ...Obj.compact({ signingTime: info.signingTime }),
  });
});

/**
 * Verify every signer of a SignedData. For each, find its certificate among the bundled and
 * supplied ones, check the contentType and messageDigest attributes against the content, check
 * an ESS signing certificate attribute when present, and verify the signature. All signers must
 * be valid. RSA PKCS#1 v1.5 and RSA-PSS (through Web Crypto), ECDSA and Ed25519 are supported.
 *
 * Trust is not checked. Validate each returned certificate with `Chain.validate`, check its
 * validity at an independently trusted time and its KeyUsage or ExtendedKeyUsage for your purpose.
 *
 * @param signed - From {@link parse}.
 * @returns The verified signers. Fails with a CmsError; see {@link CmsError} for reasons.
 * @example
 * ```ts
 * async function check(signed: Cms.SignedData, content: Uint8Array) {
 *   const signers = await Cms.verify(signed, { content, cades: true });
 *   if (!signers.ok) console.warn(signers.error.reason);
 *   return signers;
 * }
 * ```
 * @category verification
 */
export const verify: (
  signed: SignedData,
  options?: VerifyOptions,
) => AsyncResult<readonly Signer[], CmsError> = /* @__PURE__ */ Result.fn(async function* verify(
  signed: SignedData,
  options: VerifyOptions = {},
) {
  if (signed.content && options.content !== undefined)
    return fail("InvalidArgument", "Content is both attached and supplied");
  const raw = signed.content ?? options.content;
  if (raw === undefined) return fail("InvalidArgument", "Detached signature needs its content");
  if (!signed.signers.length) return fail("Signature", "No signers");
  const context: VerifyContext = {
    signed,
    content: typeof raw === "string" ? Utf8.encode(raw) : raw,
    pool: [...signed.certificates, ...(options.certificates ?? [])],
    options,
    verifyOptions: Obj.compact({
      allowSha1: options.allowSha1 || undefined,
      provider: options.provider,
      ecdsa: options.ecdsa,
      cache: options.cache,
    }),
  };
  const verified: Signer[] = [];
  for (const info of signed.signers) verified.push(yield* verifySigner(info, context));
  return Result.ok(verified);
});

const certificateSet = (certificates: readonly X509.Certificate[]) => {
  const unique = Arr.uniqueBy(certificates, (cert) => Hex.encode(cert.der));
  return unique.length
    ? [Asn1.implicit(0, Asn1.set(...unique.map((cert) => Asn1.raw(cert.der))))]
    : [];
};

/**
 * Sign content as CMS SignedData with CAdES-BES attributes: contentType, messageDigest,
 * signingTime and an ESS SigningCertificateV2 naming the signer's certificate (SHA-256). Each
 * signer is identified by issuer and serial number, and its certificate is bundled. The result
 * is verified before it is returned.
 *
 * @param content - The bytes to sign. Strings are encoded as UTF-8.
 * @param signers - One signer, or up to 16.
 * @returns The DER ContentInfo. Fails with `InvalidKey` when a key does not match its certificate
 *   or the certificate's KeyUsage forbids signing, `Unsupported` for X25519 keys, and
 *   `InvalidArgument` for invalid options.
 * @example
 * ```ts
 * function signPdf(pdf: Uint8Array, signer: Cms.SignerKey) {
 *   return Cms.sign(pdf, signer, { detached: true }); // Separate .p7s file
 * }
 * ```
 * @category signing
 */
export const sign: (
  content: Uint8Array | string,
  signers: SignerKey | readonly SignerKey[],
  options?: SignOptions,
) => AsyncResult<Uint8Array<ArrayBuffer>, CmsError> = /* @__PURE__ */ Result.fn(async function* sign(
  content: Uint8Array | string,
  signers: SignerKey | readonly SignerKey[],
  options: SignOptions = {},
) {
  const list: readonly SignerKey[] = Array.isArray(signers) ? signers : [signers as SignerKey];
  if (!list.length || list.length > MAX_SIGNERS)
    return fail("InvalidArgument", "Expected 1 to 16 signers");
  const data = typeof content === "string" ? Utf8.encode(content) : content;
  if (!(data instanceof Uint8Array))
    return fail("InvalidArgument", "Expected content bytes or text");
  const contentType = options.contentType ?? Oid.data;
  const when = options.signingTime ?? Math.floor(Date.now() / 1000);
  if (when !== false && (!Number.isSafeInteger(when) || when < -631152000 || when > 253402300799))
    return fail(
      "InvalidArgument",
      "signingTime must be whole Unix seconds in years 1950 to 9999",
    );
  const infos: Asn1.Value[] = [],
    digestAlgorithms = new Set<string>();
  for (const { key, certificate } of list) {
    if (
      !certificate?.publicKey ||
      !key?.publicKey ||
      !Key.matches(certificate.publicKey, key.publicKey)
    )
      return fail("InvalidKey", "Key does not match its certificate");
    if (!certificate.canSign)
      return fail("InvalidKey", "Certificate KeyUsage does not allow signing");
    const signer = plan("Cms.sign", key, options.signature);
    if (!signer.ok) return Result.error(fromCrypto(signer.error));
    const { hasher } = digests.get(hashOids[signer.value.hash])!;
    const digestAlgorithm = Asn1.sequence(Asn1.oid(hashOids[signer.value.hash]));
    digestAlgorithms.add(hashOids[signer.value.hash]);
    const attributes = [
      Asn1.sequence(Asn1.oid(Oid.contentType), Asn1.set(Asn1.oid(contentType))),
      Asn1.sequence(Asn1.oid(Oid.messageDigest), Asn1.set(Asn1.octetString(hasher(data)))),
      Asn1.sequence(
        Asn1.oid(Oid.signingCertificateV2),
        Asn1.set(
          Asn1.sequence(
            Asn1.sequence(
              Asn1.sequence(
                Asn1.octetString(sha256(certificate.der)),
                Asn1.sequence(
                  Asn1.sequence(Asn1.explicit(4, Asn1.raw(certificate.issuerDer))),
                  Asn1.integer(BigInt(certificate.serialNumber)),
                ),
              ),
            ),
          ),
        ),
      ),
    ];
    if (when !== false)
      attributes.push(Asn1.sequence(Asn1.oid(Oid.signingTime), Asn1.set(Asn1.time(when))));
    const signedAttributes = yield* settle(Der.encode(Asn1.set(...attributes)));
    const signature = await signer.value.sign(signedAttributes);
    if (!signature.ok) return Result.error(fromCrypto(signature.error));
    infos.push(
      Asn1.sequence(
        Asn1.integer(1),
        Asn1.sequence(
          Asn1.raw(certificate.issuerDer),
          Asn1.integer(BigInt(certificate.serialNumber)),
        ),
        digestAlgorithm,
        Asn1.raw(retag(signedAttributes)),
        signer.value.algorithm,
        Asn1.octetString(signature.value),
      ),
    );
  }
  const der = yield* settle(
    Der.encode(
      Asn1.sequence(
        Asn1.oid(Oid.signedData),
        Asn1.explicit(
          0,
          Asn1.sequence(
            Asn1.integer(contentType === Oid.data ? 1 : 3),
            Asn1.set(...[...digestAlgorithms].map((oid) => Asn1.sequence(Asn1.oid(oid)))),
            Asn1.sequence(
              Asn1.oid(contentType),
              ...(options.detached ? [] : [Asn1.explicit(0, Asn1.octetString(data))]),
            ),
            ...certificateSet([
              ...list.map((signer) => signer.certificate),
              ...(options.certificates ?? []),
            ]),
            Asn1.set(...infos),
          ),
        ),
      ),
    ),
  );
  const parsed = yield* parse(der);
  yield* await verify(
    parsed,
    options.detached ? { content: data, cades: true } : { cades: true },
  );
  return Result.ok(der);
});

/** The signed SET OF Attribute, retagged as the `[0] IMPLICIT` field of SignerInfo. */
function retag(set: Uint8Array) {
  const field = new Uint8Array(set);
  field[0] = 0xa0;
  return field;
}

/**
 * Write a `.p7b` certificate bundle: a SignedData with certificates, optional CRLs and no
 * signers, as `openssl crl2pkcs7` makes. Read it back with {@link parse}.
 *
 * @param certificates - Certificates to store. Duplicates are dropped, and DER sorts the SET, so
 *   readers should not rely on order.
 * @param crls - DER CRLs to include.
 * @returns The DER ContentInfo, or a CmsError with reason `InvalidArgument`.
 * @example
 * ```ts
 * function bundle(chain: X509.Certificate[]) {
 *   return Cms.bundle(chain).flatMap(der => Pem.encode("PKCS7", der));
 * }
 * ```
 * @category construction
 */
export const bundle: (
  certificates: readonly X509.Certificate[],
  crls?: readonly Uint8Array[],
) => Result<Uint8Array<ArrayBuffer>, CmsError> = /* @__PURE__ */ Result.fn(function* bundle(
  certificates: readonly X509.Certificate[],
  crls: readonly Uint8Array[] = [],
) {
  if (!certificates.length && !crls.length)
    return yield* fail("InvalidArgument", "Expected certificates or CRLs");
  if (
    certificates.some((cert) => !(cert?.der instanceof Uint8Array)) ||
    crls.some((crl) => !(crl instanceof Uint8Array))
  )
    return yield* fail("InvalidArgument", "Expected parsed certificates and DER CRLs");
  return yield* settle(
    Der.encode(
      Asn1.sequence(
        Asn1.oid(Oid.signedData),
        Asn1.explicit(
          0,
          Asn1.sequence(
            Asn1.integer(1),
            Asn1.set(),
            Asn1.sequence(Asn1.oid(Oid.data)),
            ...certificateSet(certificates),
            ...(crls.length
              ? [Asn1.implicit(1, Asn1.set(...crls.map((crl) => Asn1.raw(crl))))]
              : []),
            Asn1.set(),
          ),
        ),
      ),
    ),
  );
});
