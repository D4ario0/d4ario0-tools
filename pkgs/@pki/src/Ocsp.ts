/**
 * Build unsigned OCSP requests and authenticate BasicOCSPResponse evidence offline. Sending the
 * request stays with the caller: POST it as `application/ocsp-request` to a responder from
 * `X509.Certificate.authorityInfoAccess`.
 *
 * @example
 * ```ts
 * import { Ocsp, X509 } from "@d4ario0/pki";
 *
 * async function status(bytes: Uint8Array, cert: X509.Certificate, issuer: X509.Certificate) {
 *   const reply = Ocsp.parse(bytes);
 *   if (!reply.ok) return reply;
 *   return Ocsp.verify(reply.value, cert, issuer).map(entry => entry.status);
 * }
 * ```
 * @module
 */
import { equals } from "@d4ario0/stdx/bytes";
import { Result, type AsyncResult } from "@d4ario0/stdx/result";
import * as A from "./Asn1.ts";
import * as Der from "./Der.ts";
import * as X509 from "./X509.ts";
import { malformed, sequence, time } from "./_internal/asn1.ts";
import { Oid } from "./_internal/oid.ts";
import { sha1, sha256 } from "./_internal/primitives.ts";
import { code, extensions, failure, fresh, keyBits, malformedEvidence, sameName, signed, type Freshness, type RevocationError } from "./_internal/revocation.ts";
import { verifySigned, type Signed } from "./_internal/signature.ts";

export { RevocationError } from "./_internal/revocation.ts";

/** The digest identifies an issuer. It is independent of the response signature algorithm. */
export interface RequestOptions {
  /** CertID digest. SHA-256 by default; use SHA-1 for responders that require it. */
  readonly hash?: "SHA-256" | "SHA-1";
  /** Supply 16 to 32 random bytes and verify the same nonce on the response. */
  readonly nonce?: Uint8Array;
}

/**
 * Build one unsigned DER OCSPRequest for `cert`. The CertID uses SHA-256 unless `hash` is
 * `"SHA-1"`. Without a nonce the response can be cached; with one, pass the same nonce to
 * {@link verify}.
 *
 * @returns The request bytes, or a RevocationError: `WrongIssuer` when `issuer` did not issue
 *   `cert`, and `Nonce` for a nonce outside 16 to 32 bytes.
 * @example
 * ```ts
 * function query(cert: X509.Certificate, issuer: X509.Certificate) {
 *   const nonce = crypto.getRandomValues(new Uint8Array(16));
 *   return Ocsp.request(cert, issuer, { nonce }).map(body => ({ body, nonce }));
 * }
 * ```
 * @category construction
 */
export const request: (cert: X509.Certificate, issuer: X509.Certificate, options?: RequestOptions) => Result<Uint8Array<ArrayBuffer>, RevocationError> =
  /* @__PURE__ */ Result.fn(function* request(cert: X509.Certificate, issuer: X509.Certificate, options: RequestOptions = {}) {
    return yield* encodeRequest(cert, issuer, options).mapError(malformedEvidence);
  });

const encodeRequest = /* @__PURE__ */ Result.fn(function* (cert: X509.Certificate, issuer: X509.Certificate, options: RequestOptions) {
  if (!sameName(cert.issuerDer, issuer.subjectDer)) return Result.error(failure("WrongIssuer", "Certificate issuer mismatch"));
  const legacy = options.hash === "SHA-1", hash = legacy ? sha1 : sha256;
  const id = A.sequence(A.sequence(A.oid(legacy ? Oid.sha1 : Oid.sha256), A.null()),
    A.octetString(hash(cert.issuerDer)), A.octetString(hash(yield* keyBits(issuer))), A.integer(BigInt(cert.serialNumber)));
  const fields = [A.sequence(A.sequence(id))];
  if (options.nonce) {
    if (options.nonce.length < 16 || options.nonce.length > 32) return Result.error(failure("Nonce", "Expected 16 to 32 nonce bytes"));
    const value = yield* Der.encode(A.octetString(options.nonce));
    fields.push(A.explicit(2, A.sequence(A.sequence(A.oid(Oid.ocspNonce), A.octetString(value)))));
  }
  return Der.encode(A.sequence(A.sequence(...fields)));
});

/** One unverified SingleResponse. All times are Unix seconds. */
export interface SingleResponse {
  /** Digest of the CertID. */
  readonly hash: "SHA-1" | "SHA-256";
  /** Hash of the issuer's DER name. */
  readonly issuerNameHash: Uint8Array;
  /** Hash of the issuer's public key bits. */
  readonly issuerKeyHash: Uint8Array;
  /** Decimal serial number of the certificate. */
  readonly serialNumber: string;
  /** The responder's answer. `unknown` is authenticated but not conclusive. */
  readonly status: "good" | "revoked" | "unknown";
  /** When it was revoked, in Unix seconds. */
  readonly revokedAt?: number;
  /** CRLReason code, when the responder states one. */
  readonly reason?: number;
  /** When the status was known to be correct, in Unix seconds. */
  readonly thisUpdate: number;
  /** When newer status will be available, in Unix seconds. */
  readonly nextUpdate?: number;
}

/** Parsed OCSP evidence. Embedded certificates are untrusted until verification. */
export interface Response extends Signed {
  /** The responder by DER name or by SHA-1 of its key bits. */
  readonly responder: { readonly nameDer: Uint8Array } | { readonly keyHash: Uint8Array };
  /** When the response was signed, in Unix seconds. */
  readonly producedAt: number;
  /** Status for each requested certificate. */
  readonly responses: readonly SingleResponse[];
  /** Certificates the responder included, usually a delegated signer. Untrusted. */
  readonly certificates: readonly X509.Certificate[];
  /** The echoed request nonce, when present. */
  readonly nonce?: Uint8Array;
}

function generalized(value: Der.Element) {
  return value.tag === 24 ? time(value) : malformed(value, "Expected GeneralizedTime");
}

const single = Result.fn(function* (root: Der.Element) {
  const [id, state, date, ...rest] = yield* sequence(root, 3, 5);
  const [algorithm, name, key, serial] = yield* sequence(id, 4);
  const [type, params] = yield* sequence(algorithm, 1, 2);
  if (params && (params.tag !== 5 || params.content.length)) return malformed(params, "Invalid digest parameters");
  const oid = yield* Der.oid(type);
  if (oid !== Oid.sha1 && oid !== Oid.sha256) return Result.error(failure("Unsupported", "Unsupported CertID digest"));
  const hash: SingleResponse["hash"] = oid === Oid.sha1 ? "SHA-1" : "SHA-256";
  const issuerNameHash = yield* Der.octets(name), issuerKeyHash = yield* Der.octets(key);
  const number = yield* Der.integer(serial);
  if (number < 0n || issuerNameHash.length !== (hash === "SHA-1" ? 20 : 32) || issuerKeyHash.length !== issuerNameHash.length)
    return malformed(id, "Invalid CertID");
  let status: SingleResponse["status"], revokedAt: number | undefined, reason: number | undefined;
  if (state.tag === 0xa1) {
    status = "revoked";
    const info = yield* Der.children(state);
    if (!info.length || info.length > 2) return malformed(state, "Invalid RevokedInfo");
    revokedAt = yield* generalized(info[0]);
    if (info[1]) reason = yield* Der.explicit(info[1], 0).flatMap(code);
  } else if ((state.tag === 0x80 || state.tag === 0x82) && !state.content.length) {
    status = state.tag === 0x80 ? "good" : "unknown";
  } else return malformed(state, "Invalid certificate status");
  const thisUpdate = yield* generalized(date);
  let i = 0;
  const nextUpdate = rest[i]?.tag === 0xa0 ? yield* Der.explicit(rest[i++], 0).flatMap(generalized) : undefined;
  if (rest[i]) yield* Der.explicit(rest[i++], 1).flatMap(extensions);
  if (i !== rest.length || (nextUpdate !== undefined && nextUpdate <= thisUpdate)) return malformed(root, "Invalid SingleResponse");
  return Result.ok({ hash, issuerNameHash, issuerKeyHash, serialNumber: number.toString(), status, revokedAt, reason, thisUpdate, nextUpdate });
});

/**
 * Read a DER OCSPResponse holding a BasicOCSPResponse. Nothing is verified.
 *
 * @returns The response, or a RevocationError: `ResponderError` for a non-successful response
 *   status (an unauthenticated protocol error, not an `unknown` status), `Unsupported` for other
 *   response types and `Malformed` for invalid input.
 * @example
 * ```ts
 * function producedAt(bytes: Uint8Array) {
 *   return Ocsp.parse(bytes).map(response => response.producedAt); // Unix seconds
 * }
 * ```
 * @category parsing
 */
export const parse: (input: Uint8Array) => Result<Response, RevocationError> = /* @__PURE__ */ Result.fn(function* parse(input: Uint8Array) {
  return yield* decode(input).mapError(malformedEvidence);
});

const decode = /* @__PURE__ */ Result.fn(function* (input: Uint8Array) {
  const [status, body] = yield* Der.parse(input).flatMap(root => sequence(root, 1, 2));
  const value = yield* code(status);
  if (value !== 0) return Result.error(failure("ResponderError", "OCSP response status " + value));
  if (!body) return malformed(status, "Missing response bytes");
  const [type, octets] = yield* Der.explicit(body, 0).flatMap(root => sequence(root, 2));
  if ((yield* Der.oid(type)) !== Oid.ocspBasic) return Result.error(failure("Unsupported", "Expected BasicOCSPResponse"));
  const basic = yield* Der.octets(octets).flatMap(bytes => Der.parse(bytes));
  const [tbs, algorithm, signature, certs] = yield* sequence(basic, 3, 4);
  const fields = yield* sequence(tbs, 3, 5);
  let i = 0;
  if (fields[0].tag === 0xa0 && (yield* Der.explicit(fields[i++], 0).flatMap(Der.integer)) !== 0n)
    return malformed(tbs, "Unsupported response version");
  if (fields.length < i + 3) return malformed(tbs, "Incomplete ResponseData");
  const id = fields[i++];
  const responder = id.tag === 0xa1 ? { nameDer: (yield* Der.explicit(id, 1)).raw }
    : { keyHash: yield* Der.explicit(id, 2).flatMap(Der.octets) };
  const producedAt = yield* generalized(fields[i++]);
  const responses: SingleResponse[] = [];
  for (const item of yield* sequence(fields[i++], 1, 1024)) responses.push(yield* single(item));
  let nonce: Uint8Array | undefined;
  if (fields[i]) {
    const ext = yield* Der.explicit(fields[i++], 1).flatMap(extensions);
    const encoded = ext.get(Oid.ocspNonce);
    if (encoded) nonce = yield* Der.parse(encoded).flatMap(Der.octets);
  }
  if (i !== fields.length) return malformed(tbs, "Unexpected ResponseData field");
  const certificates: X509.Certificate[] = [];
  if (certs) for (const cert of yield* Der.explicit(certs, 0).flatMap(root => sequence(root, 1, 16)))
    certificates.push(yield* X509.parse(cert.raw));
  return Result.ok({ ...yield* signed(tbs, algorithm, signature), responder, producedAt, responses, certificates, nonce });
});

/** Pass the request nonce to require an exact echo. */
export interface VerifyOptions extends Freshness {
  /** Require the response to echo this request nonce. */
  readonly nonce?: Uint8Array;
  /** Optional direct delegates not embedded in the response. */
  readonly responders?: readonly X509.Certificate[];
}

/**
 * Find and authenticate the status of `cert`. The response must be signed by `issuer`, or by a
 * delegated responder that `issuer` certified with the OCSPSigning purpose. The status must be
 * fresh at `now`, and the nonce must match when given. Delegated responders are not checked
 * for revocation themselves.
 *
 * @param options - `now`, `maxAge`, `nonce`, extra `responders`, and the `X509.verify` options.
 * @returns The matching SingleResponse, whose `status` may be `revoked` or `unknown`, or a
 *   RevocationError: `WrongIssuer`, `Nonce`, `NoMatch`, `Stale`, `Unauthorized` or `Signature`.
 * @example
 * ```ts
 * async function check(reply: Ocsp.Response, cert: X509.Certificate, issuer: X509.Certificate) {
 *   const result = await Ocsp.verify(reply, cert, issuer);
 *   return result.ok ? result.value.status : "unverified";
 * }
 * ```
 * @category verification
 */
export const verify: (response: Response, cert: X509.Certificate, issuer: X509.Certificate, options?: VerifyOptions) =>
  AsyncResult<SingleResponse, RevocationError> = /* @__PURE__ */ Result.fn(async function* verify(
  response: Response, cert: X509.Certificate, issuer: X509.Certificate, options: VerifyOptions = {},
) {
  const now = options.now ?? Date.now() / 1000;
  if (!sameName(cert.issuerDer, issuer.subjectDer)) return Result.error(failure("WrongIssuer", "Certificate issuer mismatch"));
  if (options.nonce && (!response.nonce || !equals(options.nonce, response.nonce)))
    return Result.error(failure("Nonce", "Missing or mismatched OCSP nonce"));
  const bits = keyBits(issuer);
  if (!bits.ok) return Result.error(malformedEvidence(bits.error));
  let match: SingleResponse | undefined;
  for (const entry of response.responses) {
    if (entry.serialNumber !== cert.serialNumber) continue;
    const hash = entry.hash === "SHA-1" ? sha1 : sha256;
    if (!equals(entry.issuerKeyHash, hash(bits.value)) || !equals(entry.issuerNameHash, hash(cert.issuerDer))) continue;
    if (match) return Result.error(failure("NoMatch", "Ambiguous OCSP status"));
    match = entry;
  }
  if (!match) return Result.error(failure("NoMatch", "No matching CertID"));
  if (response.producedAt > now || response.producedAt < match.thisUpdate || !fresh(match.thisUpdate, match.nextUpdate, now, options.maxAge))
    return Result.error(failure("Stale", "OCSP response outside its update interval"));
  const id = response.responder;
  let error = failure("Unauthorized", "No authorized OCSP signer");
  for (const signer of [issuer, ...response.certificates, ...(options.responders ?? [])]) {
    if ("nameDer" in id) {
      if (!sameName(id.nameDer, signer.subjectDer)) continue;
    } else {
      const key = keyBits(signer);
      if (!key.ok || !equals(sha1(key.value), id.keyHash)) continue;
    }
    if (signer !== issuer) {
      if (!sameName(signer.issuerDer, issuer.subjectDer) || signer.unhandledCritical.length ||
        !signer.extendedKeyUsage?.includes(X509.Purpose.ocspSigning) ||
        (signer.keyUsage && !signer.keyUsage.includes("digitalSignature")) ||
        response.producedAt < signer.notBefore || now > signer.notAfter) continue;
      const authorized = await X509.verify(signer, issuer, options);
      if (!authorized.ok || !authorized.value) continue;
    }
    // A nonce-bound response answers one request, so its signature is never remembered.
    const verified = await verifySigned("Ocsp.verify", response, signer, response.nonce ? { ...options, cache: undefined } : options);
    if (verified.ok && verified.value) return Result.ok(match);
    error = failure("Signature", "Invalid OCSP signature", verified.error);
  }
  return Result.error(error);
});
