/**
 * RFC 3161 time-stamps: build requests, read and verify responses and tokens, run a small
 * time-stamping authority, and time-stamp CMS signatures (CAdES-T).
 *
 * A verified token proves that a hash existed at `time`, according to a TSA whose certificate
 * signed it. As with `Cms.verify`, trust in that certificate is the caller's: pass
 * `timestamp.certificate` to `Chain.validate` with your TSA trust anchors. Fetching stays with
 * the caller: POST the request with `Content-Type: application/timestamp-query`.
 *
 * @example
 * ```ts
 * import { Tsp } from "@d4ario0/pki";
 *
 * const request = Tsp.request("signed document");
 * if (request.ok) console.log(request.value.hash); // "SHA-256"
 * ```
 * @module
 */
import { equals, toBigInt } from "@d4ario0/stdx/Bytes";
import * as Utf8 from "@d4ario0/stdx/Encoding/Utf8";
import { Result, type AsyncResult } from "@d4ario0/stdx/Result";
import { TaggedError } from "@d4ario0/stdx/Data/TaggedErrors";
import * as Asn1 from "./Asn1.ts";
import * as Cms from "./Cms.ts";
import * as Der from "./Der.ts";
import * as Key from "./Key.ts";
import type * as X509 from "./X509.ts";
import { sequence } from "./_internal/asn1.ts";
import { generalName } from "./_internal/extensions.ts";
import { Oid } from "./_internal/oid.ts";
import { randomBytes, sha1, sha256, sha384, sha512, type Hasher } from "./_internal/primitives.ts";
import { hashOids } from "./_internal/pss.ts";

/**
 * Why a time-stamp operation failed.
 * @category errors
 */
export class TspError extends TaggedError("Tsp.TspError")<{
  message: string;
  /**
   * - `Malformed` / `Unsupported` / `InvalidArgument`: bad input, algorithms or options.
   * - `Rejected`: the TSA answered with a status other than granted. See `status` and `failInfo`.
   * - `Imprint`: the token time-stamps another hash.
   * - `Nonce` / `Policy`: the token does not answer this request.
   * - `TsaCertificate`: the signer is not a time-stamping certificate, was not included when
   *   requested, or was not valid at the stated time.
   * - `Signature`: the token's CMS signature failed. `cause` holds the `Cms.CmsError`.
   */
  reason: "Malformed" | "Unsupported" | "InvalidArgument" | "Rejected" | "Imprint" | "Nonce" | "Policy" |
    "TsaCertificate" | "Signature";
  cause?: unknown;
}> {}

/** Digests for message imprints. */
export type Hash = "SHA-256" | "SHA-384" | "SHA-512";

/** A time-stamp request, kept to check the response against. */
export interface Request {
  /** DER TimeStampReq to send. */
  readonly der: Uint8Array<ArrayBuffer>;
  /** Digest used for the message imprint. */
  readonly hash: Hash;
  /** The hashed message. */
  readonly digest: Uint8Array;
  /** The nonce the response must echo. */
  readonly nonce?: bigint;
  /** The requested TSA policy OID. */
  readonly policy?: string;
  /** Whether the TSA was asked to include its certificate. */
  readonly certReq: boolean;
}

/** Options for {@link request}. */
export interface RequestOptions {
  /** Defaults to SHA-256. */
  readonly hash?: Hash;
  /** Pass `data` as an already computed digest of `hash`. */
  readonly prehashed?: boolean;
  /** A random 64-bit nonce by default. Pass a positive bigint, or `false` to omit it. */
  readonly nonce?: bigint | false;
  /** Ask for a specific TSA policy OID. */
  readonly policy?: string;
  /** Ask the TSA to include its certificate. Defaults to `true`. */
  readonly certReq?: boolean;
}

/** Content of a time-stamp token (RFC 3161 TSTInfo). */
export interface TstInfo {
  /** TSA policy OID. */
  readonly policy: string;
  /** Digest OID of the message imprint. */
  readonly hashAlgorithm: string;
  /** Hash of the time-stamped data. */
  readonly hashedMessage: Uint8Array;
  /** Decimal serial number, unique per TSA. */
  readonly serialNumber: string;
  /** Unix seconds, with any fraction the TSA wrote. */
  readonly time: number;
  /** Accuracy in seconds, when stated. */
  readonly accuracy?: number;
  /** Whether tokens from this TSA can be ordered by time alone. */
  readonly ordering: boolean;
  /** The request nonce, echoed. */
  readonly nonce?: bigint;
  /** The TSA's name, when stated. */
  readonly tsa?: X509.GeneralName;
}

/** A parsed, unverified time-stamp token: CMS SignedData holding a TSTInfo. */
export interface Token {
  /** The token's CMS SignedData. */
  readonly signed: Cms.SignedData;
  /** The TSTInfo the TSA signed. */
  readonly info: TstInfo;
  /** The token's DER or BER ContentInfo. */
  readonly bytes: Uint8Array;
}

/** A parsed TimeStampResp. */
export interface Response {
  /** 0 granted, 1 granted with modifications, 2 rejection, 3 waiting, 4 and 5 revocation notices. */
  readonly status: number;
  /** Free text the TSA added, often the reason for a rejection. */
  readonly statusText: readonly string[];
  /** Failure names such as `badAlg`, `badRequest`, `badDataFormat` or `timeNotAvailable`. */
  readonly failInfo: readonly string[];
  /** Present when the status is 0 or 1. */
  readonly token?: Token;
}

/** A verified time-stamp. */
export interface Timestamp {
  /** Unix seconds. */
  readonly time: number;
  /** Stated accuracy in seconds. */
  readonly accuracy?: number;
  /** Decimal serial number, unique per TSA. */
  readonly serialNumber: string;
  /** The TSA policy the token was issued under. */
  readonly policy: string;
  /** The TSA certificate that signed the token. Validate it with `Chain.validate`. */
  readonly certificate: X509.Certificate;
  /** The full TSTInfo. */
  readonly info: TstInfo;
}

/** Options for {@link verify}. */
export interface VerifyOptions {
  /** The time-stamped data. Give this or `digest`. */
  readonly data?: Uint8Array | string;
  /** The hash of the time-stamped data, in the token's digest algorithm. */
  readonly digest?: Uint8Array;
  /** More certificates to find the TSA among. */
  readonly certificates?: readonly X509.Certificate[];
  /** Accept SHA-1 imprints and signatures, for old archives only. */
  readonly allowSha1?: boolean;
  /** Web Crypto provider for RSA. */
  readonly provider?: Crypto;
  /** Verify ECDSA in `"sync"` TypeScript (default) or through `"web"` Crypto. */
  readonly ecdsa?: "sync" | "web";
  /** A shared `X509.signatureCache`. */
  readonly cache?: X509.SignatureCache;
}

/** A time-stamping authority for {@link respond}. */
export interface Authority {
  /** The TSA's private key. */
  readonly key: Key.PrivateKey;
  /** Must have a critical ExtendedKeyUsage of timeStamping only. */
  readonly certificate: X509.Certificate;
  /** Policy OID written in every token. */
  readonly policy: string;
  /** Chain certificates to include when the request asks for certificates. */
  readonly certificates?: readonly X509.Certificate[];
}

/** Options for {@link respond}. */
export interface RespondOptions {
  /** Unix seconds. Defaults to now, rounded down to a second. */
  readonly time?: number;
  /** Positive serial number. Defaults to 64 random bits. */
  readonly serialNumber?: bigint;
  /** Stated accuracy in whole seconds. */
  readonly accuracy?: number;
}

type Failure = Der.MalformedDer | TspError | Der.InvalidValue;
const fail = (reason: TspError["reason"], message: string, cause?: unknown): Result<never, TspError> =>
  Result.error(new TspError({ reason, message, cause }));
const settle = <T>(result: Result<T, Failure | Cms.CmsError>): Result<T, TspError> => {
  if (result.ok) return result;
  const error: Failure | Cms.CmsError = result.error;
  if (error instanceof TspError) return Result.error(error);
  if (error instanceof Cms.CmsError) return Result.error(new TspError({
    reason: error.reason === "Malformed" || error.reason === "Unsupported" || error.reason === "InvalidArgument"
      ? error.reason : "Signature", message: error.message, cause: error,
  }));
  return Result.error(new TspError({
    reason: error instanceof Der.MalformedDer ? "Malformed" : "InvalidArgument", message: error.message, cause: error,
  }));
};

const hashers: Record<string, { name: Hash | "SHA-1"; hasher: Hasher }> = {
  [Oid.sha1]: { name: "SHA-1", hasher: sha1 }, [Oid.sha256]: { name: "SHA-256", hasher: sha256 },
  [Oid.sha384]: { name: "SHA-384", hasher: sha384 }, [Oid.sha512]: { name: "SHA-512", hasher: sha512 },
};
const byName: Record<Hash, Hasher> = { "SHA-256": sha256, "SHA-384": sha384, "SHA-512": sha512 };
const failures = [
  "badAlg", "", "badRequest", "", "", "badDataFormat", "", "", "", "", "", "", "", "", "timeNotAvailable",
  "unacceptedPolicy", "unacceptedExtension", "addInfoNotAvailable", "", "", "", "", "", "", "", "systemFailure",
];
const dotted = /^[0-2](\.(0|[1-9]\d*))+$/;
const bytesOf = (data: Uint8Array | string) => typeof data === "string" ? Utf8.encode(data) : data;

function randomPositive(size: number) {
  return randomBytes(size).map(bytes => {
    bytes[0] = (bytes[0] & 0x7f) | 0x40;
    return toBigInt(bytes);
  }).mapError(cause => new TspError({ reason: "InvalidArgument", message: "No secure randomness", cause }));
}

/**
 * Build a TimeStampReq for `data`. Keep the returned request to check the response.
 *
 * @returns The request, or a TspError with reason `InvalidArgument`.
 * @example
 * ```ts
 * const request = Tsp.request("invoice", { hash: "SHA-384" });
 * if (request.ok) console.log(request.value.hash); // "SHA-384"
 * ```
 * @category construction
 */
export const request: (data: Uint8Array | string, options?: RequestOptions) => Result<Request, TspError> = /* @__PURE__ */ Result.fn(function* request(data: Uint8Array | string, options: RequestOptions = {}) {
  const hash = options.hash ?? "SHA-256";
  if (!Object.hasOwn(byName, hash)) return fail("InvalidArgument", "Imprint hashes are SHA-256, SHA-384 and SHA-512");
  const input = bytesOf(data);
  if (!(input instanceof Uint8Array)) return fail("InvalidArgument", "Expected bytes or text");
  const digest = options.prehashed ? new Uint8Array(input) : byName[hash](input);
  if (digest.length !== byName[hash].outputLen) return fail("InvalidArgument", "Digest length does not match " + hash);
  if (options.policy !== undefined && !dotted.test(options.policy)) return fail("InvalidArgument", "Invalid policy OID");
  const nonce = options.nonce === false ? undefined : options.nonce ?? (yield* randomPositive(8));
  if (nonce !== undefined && (typeof nonce !== "bigint" || nonce < 1n)) return fail("InvalidArgument", "Nonce must be a positive bigint");
  const certReq = options.certReq ?? true;
  const der = yield* settle(Der.encode(Asn1.sequence(
    Asn1.integer(1), Asn1.sequence(Asn1.sequence(Asn1.oid(hashOids[hash])), Asn1.octetString(digest)),
    ...(options.policy ? [Asn1.oid(options.policy)] : []), ...(nonce !== undefined ? [Asn1.integer(nonce)] : []),
    ...(certReq ? [Asn1.boolean(true)] : []))));
  return Result.ok({
    der, hash, digest, certReq, ...(nonce !== undefined ? { nonce } : {}), ...(options.policy ? { policy: options.policy } : {}),
  });
});

/**
 * Read a DER TimeStampReq, as a TSA receives it. Requests with extensions are refused.
 *
 * @returns The request, or a TspError with reason `Malformed` or `Unsupported`.
 * @example
 * ```ts
 * const request = Tsp.request("invoice", { nonce: 42n });
 * request.flatMap(r => Tsp.parseRequest(r.der)).map(r => r.nonce); // Ok(42n)
 * ```
 * @category parsing
 */
export const parseRequest: (der: Uint8Array) => Result<Request, TspError> = /* @__PURE__ */ Result.fn(function* parseRequest(der: Uint8Array) {
  return yield* settle(decodeRequest(der));
});

const decodeRequest = /* @__PURE__ */ Result.fn(function* (der: Uint8Array) {
  const fields = yield* Der.parse(der).flatMap(root => sequence(root, 2, 6));
  if ((yield* Der.integer(fields[0])) !== 1n) return fail("Unsupported", "Expected TimeStampReq version 1");
  const [algorithm, hashed] = yield* sequence(fields[1], 2);
  const [oid, params] = yield* sequence(algorithm, 1, 2);
  if (params && params.tag !== 5) return fail("Malformed", "Unexpected hash parameters");
  const hashOid = yield* Der.oid(oid);
  const hash = (Object.keys(byName) as Hash[]).find(name => hashOids[name] === hashOid);
  if (!hash) return fail("Unsupported", "Unsupported imprint hash " + hashOid);
  const digest = yield* Der.octets(hashed);
  if (digest.length !== byName[hash].outputLen) return fail("Malformed", "Imprint length does not match its hash");
  let i = 2, policy: string | undefined, nonce: bigint | undefined, certReq = false;
  if (fields[i]?.tag === 6) policy = yield* Der.oid(fields[i++]);
  if (fields[i]?.tag === 2) nonce = yield* Der.integer(fields[i++]);
  if (fields[i]?.tag === 1) certReq = fields[i++].content[0] === 0xff;
  if (fields[i]?.tag === 0xa0) return fail("Unsupported", "Request extensions are not supported");
  if (i !== fields.length) return fail("Malformed", "Unexpected TimeStampReq field");
  return Result.ok({
    der: new Uint8Array(der), hash, digest, certReq, ...(nonce !== undefined ? { nonce } : {}), ...(policy ? { policy } : {}),
  });
});

/** GeneralizedTime with optional fractional seconds, as TSTInfo allows. */
const generalizedTime: (element: Der.Element) => Result<number, Failure> = /* @__PURE__ */ Result.fn(function* generalizedTime(element: Der.Element) {
  // Bound the length before decoding: genTime comes from the TSA, and the longest real value is
  // well under 64 bytes (YYYYMMDDHHMMSS, a fraction and Z).
  if (element.tag !== 24 || element.content.length > 64) return yield* fail("Malformed", "Invalid genTime");
  const text = Utf8.decode(element.content);
  const match = text.ok ? /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d*[1-9]))?Z$/.exec(text.value) : null;
  if (!match) return yield* fail("Malformed", "Invalid genTime");
  const [, y, mo, d, h, mi, s, fraction] = match;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}.000Z`;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== iso) return yield* fail("Malformed", "Invalid genTime");
  return date.getTime() / 1000 + (fraction ? Number("0." + fraction) : 0);
});

const tstInfo = Result.fn(function* (bytes: Uint8Array) {
  const fields = yield* Der.parse(bytes).flatMap(root => sequence(root, 5, 10));
  if ((yield* Der.integer(fields[0])) !== 1n) return fail("Unsupported", "Expected TSTInfo version 1");
  const policy = yield* Der.oid(fields[1]);
  const [algorithm, hashed] = yield* sequence(fields[2], 2);
  const [hashOid] = yield* sequence(algorithm, 1, 2);
  const hashAlgorithm = yield* Der.oid(hashOid);
  const hashedMessage = yield* Der.octets(hashed);
  const serial = yield* Der.integer(fields[3]);
  if (serial < 0n) return fail("Malformed", "Negative serial number");
  const time = yield* generalizedTime(fields[4]);
  let i = 5, accuracy: number | undefined, ordering = false, nonce: bigint | undefined, tsa: X509.GeneralName | undefined;
  if (fields[i]?.tag === 0x30) {
    let total = 0;
    for (const part of yield* Der.children(fields[i++])) {
      const scale = part.tag === 2 ? 1 : part.tag === 0x80 ? 1e-3 : part.tag === 0x81 ? 1e-6 : 0;
      if (!scale || part.content.length > 6) return fail("Malformed", "Invalid accuracy");
      total += Number(toBigInt(part.content)) * scale;
    }
    accuracy = total;
  }
  if (fields[i]?.tag === 1) ordering = fields[i++].content[0] === 0xff;
  if (fields[i]?.tag === 2) nonce = yield* Der.integer(fields[i++]);
  if (fields[i]?.tag === 0xa0) {
    tsa = yield* generalName(yield* Der.explicit(fields[i++], 0)).mapError(
      (cause) => new TspError({ reason: "Malformed", message: "Invalid TSA name", cause }),
    );
  }
  if (fields[i]?.tag === 0xa1) i++;
  if (i !== fields.length) return fail("Malformed", "Unexpected TSTInfo field");
  return Result.ok({
    policy, hashAlgorithm, hashedMessage, serialNumber: serial.toString(), time, ordering,
    ...(accuracy !== undefined ? { accuracy } : {}), ...(nonce !== undefined ? { nonce } : {}), ...(tsa ? { tsa } : {}),
  });
});

/**
 * Read a time-stamp token: a CMS ContentInfo holding a TSTInfo, as found in a response or
 * a signature's unsigned attributes. Nothing is verified.
 * @returns The unverified token or a `TspError` for malformed or unsupported input.
 * @example
 * ```ts
 * function claimedTime(bytes: Uint8Array) {
 *   return Tsp.parseToken(bytes).map(token => token.info.time); // Not yet verified
 * }
 * ```
 * @category parsing
 */
export const parseToken: (bytes: Uint8Array) => Result<Token, TspError> = /* @__PURE__ */ Result.fn(function* parseToken(bytes: Uint8Array) {
  return yield* settle(decodeToken(bytes));
});

const decodeToken = /* @__PURE__ */ Result.fn(function* (bytes: Uint8Array) {
  const signed = yield* Cms.parse(bytes);
  if (signed.contentType !== Oid.tstInfo || !signed.content) return fail("Malformed", "Expected a TSTInfo token");
  if (signed.signers.length !== 1) return fail("Malformed", "Expected one TSA signer");
  return Result.ok({ signed, info: yield* tstInfo(signed.content), bytes });
});

/**
 * Read a TimeStampResp. A granted response carries a parsed token. Nothing is verified.
 *
 * @returns The response, or a `TspError`: `InvalidArgument` above 16 MiB, `Malformed` for invalid
 *   structure or `Unsupported` for unsupported features.
 * @example
 * ```ts
 * function inspect(bytes: Uint8Array) {
 *   const reply = Tsp.parseResponse(bytes);
 *   if (reply.ok && reply.value.status > 1) console.warn(reply.value.failInfo);
 *   return reply;
 * }
 * ```
 * @category parsing
 */
export const parseResponse: (bytes: Uint8Array) => Result<Response, TspError> = /* @__PURE__ */ Result.fn(function* parseResponse(bytes: Uint8Array) {
  return yield* settle(decodeResponse(bytes));
});

const decodeResponse = /* @__PURE__ */ Result.fn(function* (bytes: Uint8Array) {
  if (bytes.length > 16 * 1024 * 1024) return fail("InvalidArgument", "Response larger than 16 MiB");
  const [statusInfo, tokenElement] = yield* Der.parse(bytes, { encoding: "ber" }).flatMap(root => sequence(root, 1, 2));
  const fields = yield* sequence(statusInfo, 1, 3);
  const status = Number(yield* Der.integer(fields[0]));
  const statusText: string[] = [], failInfo: string[] = [];
  let i = 1;
  if (fields[i]?.tag === 0x30) for (const text of yield* Der.children(fields[i++])) {
    if (text.tag !== 12) return fail("Malformed", "Expected UTF8String status text");
    const decoded = Utf8.decode(text.content);
    if (!decoded.ok) return fail("Malformed", "Invalid UTF8String status text");
    statusText.push(decoded.value);
  }
  if (fields[i]?.tag === 3) {
    const { bytes: bits } = yield* Der.bitString(fields[i++]);
    failures.forEach((name, bit) => { if (name && bits[bit >> 3] & (0x80 >> (bit & 7))) failInfo.push(name); });
  }
  if (i !== fields.length || status < 0 || status > 5) return fail("Malformed", "Invalid PKIStatusInfo");
  const granted = status === 0 || status === 1;
  if (granted !== !!tokenElement) return fail("Malformed", granted ? "Granted response without a token" : "Token in a failed response");
  return Result.ok({ status, statusText, failInfo, ...(tokenElement ? { token: yield* parseToken(tokenElement.raw) } : {}) });
});

const tsaCertificate = /* @__PURE__ */ Result.fn(function* tsaCertificate(cert: X509.Certificate, time: number) {
  const eku = cert.extensions.find(extension => extension.oid === "2.5.29.37");
  if (!eku?.critical || cert.extendedKeyUsage?.length !== 1 || cert.extendedKeyUsage[0] !== Oid.timeStamping)
    return yield* fail("TsaCertificate", "TSA certificates need a critical ExtendedKeyUsage of timeStamping only");
  if (time < cert.notBefore || time > cert.notAfter) return yield* fail("TsaCertificate", "Time-stamp outside the TSA certificate validity");
  return undefined;
});

/**
 * Verify a token: the TSA's CMS signature with its ESS signing certificate attribute (RFC 5816
 * signingCertificateV2 or RFC 3161 v1), the TSA certificate's timeStamping usage and validity at
 * the stated time, and the message imprint against `data` or `digest`.
 *
 * @returns The time-stamp or a `TspError` for an unsupported hash, invalid input, a mismatched imprint,
 *   failed CMS verification or invalid TSA certificate.
 *   Validate `certificate` with `Chain.validate` separately.
 * @example
 * ```ts
 * async function check(token: Tsp.Token, data: Uint8Array) {
 *   const stamp = await Tsp.verify(token, { data });
 *   if (!stamp.ok) console.warn(stamp.error.reason);
 *   return stamp; // Still check the TSA certificate chain.
 * }
 * ```
 * @category verification
 */
export const verify: (token: Token, options: VerifyOptions) => AsyncResult<Timestamp, TspError> = /* @__PURE__ */ Result.fn(async function* verify(token: Token, options: VerifyOptions) {
  const { info } = token;
  const digest = hashers[info.hashAlgorithm];
  if (!digest) return fail("Unsupported", "Unsupported imprint hash " + info.hashAlgorithm);
  if (digest.name === "SHA-1" && !options.allowSha1) return fail("Unsupported", "SHA-1 imprints are not accepted");
  if (options.data === undefined === (options.digest === undefined)) return fail("InvalidArgument", "Give data or digest");
  const expected = options.digest ?? digest.hasher(bytesOf(options.data!));
  if (!equals(expected, info.hashedMessage)) return fail("Imprint", "The token time-stamps other data");
  const signers = yield* settle(await Cms.verify(token.signed, {
    cades: true, ...(options.certificates ? { certificates: options.certificates } : {}),
    ...(options.allowSha1 ? { allowSha1: true } : {}), ...(options.provider ? { provider: options.provider } : {}),
    ...(options.ecdsa ? { ecdsa: options.ecdsa } : {}), ...(options.cache ? { cache: options.cache } : {}),
  }));
  const certificate = signers[0].certificate;
  yield* tsaCertificate(certificate, info.time);
  return Result.ok({
    time: info.time, serialNumber: info.serialNumber, policy: info.policy, certificate, info,
    ...(info.accuracy !== undefined ? { accuracy: info.accuracy } : {}),
  });
});

/**
 * Check a TimeStampResp against the request that produced it: granted status, imprint, nonce,
 * requested policy, an included TSA certificate when `certReq` was set, then {@link verify}.
 *
 * @returns The verified time-stamp, or a TspError. `Rejected` carries the status text and failure names.
 * @example
 * ```ts
 * async function check(bytes: Uint8Array, sent: Tsp.Request) {
 *   const reply = Tsp.parseResponse(bytes);
 *   if (!reply.ok) return reply;
 *   return Tsp.verifyResponse(reply.value, sent);
 * }
 * ```
 * @category verification
 */
export const verifyResponse: (response: Response, sent: Request, options?: Omit<VerifyOptions, "data" | "digest">) => AsyncResult<Timestamp, TspError> = /* @__PURE__ */ Result.fn(async function* verifyResponse(response: Response, sent: Request, options: Omit<VerifyOptions, "data" | "digest"> = {}) {
  if (!response.token) {
    const detail = [...response.statusText, ...response.failInfo].join("; ");
    return fail("Rejected", `TSA status ${response.status}${detail ? ": " + detail : ""}`);
  }
  const { info, signed } = response.token;
  if (info.hashAlgorithm !== hashOids[sent.hash]) return fail("Imprint", "The token uses another imprint hash");
  if (sent.nonce !== info.nonce) return fail("Nonce", "The token does not carry the request nonce");
  if (sent.policy && sent.policy !== info.policy) return fail("Policy", "The token uses another policy");
  if (sent.certReq && !signed.certificates.length) return fail("TsaCertificate", "The TSA certificate was requested but not included");
  if (!sent.certReq && signed.certificates.length) return fail("TsaCertificate", "Certificates were included without being requested");
  return verify(response.token, { ...options, digest: sent.digest });
});

/**
 * Answer a TimeStampReq as a time-stamping authority: write a granted TimeStampResp whose token
 * is CMS SignedData with an ESS signingCertificateV2 attribute. Suitable for internal TSAs and
 * tests. It does not keep a clock source or serial number registry; the caller provides both.
 *
 * @param der - The DER TimeStampReq.
 * @returns The DER TimeStampResp or a `TspError`: `Malformed` or `Unsupported` for request errors,
 *   `Policy` for a policy mismatch, `TsaCertificate` for invalid TSA usage or validity dates,
 *   `InvalidArgument` for invalid settings or unavailable randomness, or `Signature` for a signing failure.
 * @example
 * ```ts
 * async function reply(request: Uint8Array, tsa: Tsp.Authority) {
 *   const body = await Tsp.respond(request, tsa);
 *   if (!body.ok) console.warn(body.error.reason);
 *   return body;
 * }
 * ```
 * @category construction
 */
export const respond: (der: Uint8Array, authority: Authority, options?: RespondOptions) => AsyncResult<Uint8Array<ArrayBuffer>, TspError> = /* @__PURE__ */ Result.fn(async function* respond(der: Uint8Array, authority: Authority, options: RespondOptions = {}) {
  const sent = yield* parseRequest(der);
  if (!authority?.certificate || !dotted.test(authority.policy ?? "")) return fail("InvalidArgument", "Authority needs a certificate and a policy OID");
  if (sent.policy && sent.policy !== authority.policy) return fail("Policy", "Unaccepted policy");
  const time = options.time ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(time) || time < 0 || time > 253402300799) return fail("InvalidArgument", "Time must be whole Unix seconds");
  yield* tsaCertificate(authority.certificate, time);
  const serial = options.serialNumber ?? (yield* randomPositive(8));
  if (typeof serial !== "bigint" || serial < 1n) return fail("InvalidArgument", "Serial number must be a positive bigint");
  if (options.accuracy !== undefined && (!Number.isSafeInteger(options.accuracy) || options.accuracy < 1))
    return fail("InvalidArgument", "Accuracy must be a positive whole number of seconds");
  const info = yield* settle(Der.encode(Asn1.sequence(
    Asn1.integer(1), Asn1.oid(authority.policy),
    Asn1.sequence(Asn1.sequence(Asn1.oid(hashOids[sent.hash])), Asn1.octetString(sent.digest)),
    Asn1.integer(serial), Asn1.generalizedTime(time),
    ...(options.accuracy ? [Asn1.sequence(Asn1.integer(options.accuracy))] : []),
    ...(sent.nonce !== undefined ? [Asn1.integer(sent.nonce)] : []))));
  const token = yield* settle(await Cms.sign(info, { key: authority.key, certificate: authority.certificate }, {
    contentType: Oid.tstInfo, signingTime: time,
    ...(sent.certReq ? { certificates: authority.certificates ?? [] } : {}),
  }));
  const signed = sent.certReq ? token : yield* settle(withoutCertificates(token));
  return settle(Der.encode(Asn1.sequence(Asn1.sequence(Asn1.integer(0)), Asn1.raw(signed))));
});

/** Drop the certificates field from our own DER SignedData. */
const withoutCertificates = Result.fn(function* (der: Uint8Array) {
  const [type, wrapper] = yield* Der.parse(der).flatMap(root => sequence(root, 2));
  const fields = yield* Der.explicit(wrapper, 0).flatMap(Der.children);
  return Der.encode(Asn1.sequence(Asn1.raw(type.raw), Asn1.explicit(0, Asn1.sequence(
    ...fields.filter(field => field.tag !== 0xa0).map(field => Asn1.raw(field.raw))))));
});

/**
 * Read the signature time-stamp tokens (id-aa-signatureTimeStampToken) in a signer's unsigned
 * attributes, as CAdES-T adds them. Verify each with {@link verify} and `data: info.signature`.
 * @returns The tokens, an empty array if absent, or a `TspError` if a token cannot be parsed.
 * @example
 * ```ts
 * function count(info: Cms.SignerInfo) {
 *   return Tsp.signatureTimestamps(info).map(tokens => tokens.length);
 * }
 * ```
 * @category inspection
 */
export const signatureTimestamps: (info: Cms.SignerInfo) => Result<readonly Token[], TspError> = /* @__PURE__ */ Result.fn(function* signatureTimestamps(info: Cms.SignerInfo) {
  return yield* settle(readTimestamps(info));
});

const readTimestamps = /* @__PURE__ */ Result.fn(function* (info: Cms.SignerInfo) {
  if (!info.unsignedAttributes) return Result.ok([]);
  const tokens: Token[] = [];
  for (const attribute of yield* Der.parse(info.unsignedAttributes, { encoding: "ber" }).flatMap(Der.children)) {
    const [type, values] = yield* sequence(attribute, 2);
    if ((yield* Der.oid(type)) !== Oid.signatureTimeStampToken) continue;
    for (const value of yield* Der.children(values)) tokens.push(yield* parseToken(value.raw));
  }
  return Result.ok(tokens);
});

/**
 * Add a signature time-stamp token to one signer of a DER CMS SignedData, making a CAdES-T
 * signature. Request the token with `Tsp.request(signerInfo.signature)`. The signed parts are
 * copied unchanged. Streamed BER input must be re-encoded as DER first.
 *
 * @param signedDer - The DER ContentInfo, such as `Cms.sign` output.
 * @param token - The token's ContentInfo, `response.token.bytes`.
 * @param signer - Index of the signer in `signerInfos`. Defaults to 0.
 * @returns Updated DER or a `TspError` for invalid input, a missing signer or malformed token DER.
 *   This does not authenticate the token.
 * @example
 * ```ts
 * function timestamp(p7s: Uint8Array, token: Tsp.Token) {
 *   return Tsp.attach(p7s, token.bytes, 0); // Update the first signer.
 * }
 * ```
 * @category updates
 */
export const attach: (signedDer: Uint8Array, token: Uint8Array, signer?: number) => Result<Uint8Array<ArrayBuffer>, TspError> = /* @__PURE__ */ Result.fn(function* attach(signedDer: Uint8Array, token: Uint8Array, signer = 0) {
  return yield* settle(attachTo(signedDer, token, signer));
});

const attachTo = /* @__PURE__ */ Result.fn(function* (signedDer: Uint8Array, token: Uint8Array, signer: number) {
  const parsed = yield* Der.parse(signedDer).mapError(
    (cause) => new TspError({ reason: "InvalidArgument", message: "attach needs DER input", cause }),
  );
  const [type, wrapper] = yield* sequence(parsed, 2);
  const fields = yield* Der.explicit(wrapper, 0).flatMap(Der.children);
  const infos = yield* Der.children(fields[fields.length - 1]);
  if (!Number.isSafeInteger(signer) || !infos[signer]) return fail("InvalidArgument", "No such signer");
  yield* Der.parse(token);
  const attribute = Asn1.sequence(Asn1.oid(Oid.signatureTimeStampToken), Asn1.set(Asn1.raw(token)));
  const parts = yield* Der.children(infos[signer]);
  const last = parts[parts.length - 1];
  const existing = last.tag === 0xa1 ? (yield* Der.children(last)).map(item => Asn1.raw(item.raw)) : [];
  const kept = last.tag === 0xa1 ? parts.slice(0, -1) : parts;
  const updated = Asn1.sequence(...kept.map(part => Asn1.raw(part.raw)), Asn1.implicit(1, Asn1.set(...existing, attribute)));
  return Der.encode(Asn1.sequence(Asn1.raw(type.raw), Asn1.explicit(0, Asn1.sequence(
    ...fields.slice(0, -1).map(field => Asn1.raw(field.raw)),
    Asn1.set(...infos.map((info, i) => i === signer ? updated : Asn1.raw(info.raw)))))));
});
