/**
 * Read complete, direct X.509 certificate revocation lists and verify status offline.
 * Fetching stays with the caller; the URLs are in `X509.Certificate.crlDistributionPoints`.
 *
 * @example
 * ```ts
 * import { Crl, X509 } from "@d4ario0/pki";
 *
 * async function check(der: Uint8Array, issuer: X509.Certificate, cert: X509.Certificate) {
 *   const list = Crl.parse(der);
 *   if (!list.ok || !Crl.appliesTo(list.value, cert)) return "unknown";
 *   const valid = await Crl.verify(list.value, issuer);
 *   if (!valid.ok || !valid.value) return "unknown";
 *   return Crl.lookup(list.value, cert.serialNumber) ? "revoked" : "not listed";
 * }
 * ```
 * @module
 */
import * as Utf8 from "@d4ario0/stdx/Encoding/Utf8";
import { equals } from "@d4ario0/stdx/Bytes";
import { Result, type AsyncResult } from "@d4ario0/stdx/Result";
import * as A from "./Asn1.ts";
import * as Der from "./Der.ts";
import * as Pem from "./Pem.ts";
import type { Certificate } from "./X509.ts";
import { malformed, sequence, time } from "./_internal/asn1.ts";
import { Oid } from "./_internal/oid.ts";
import { code, extensions, failure, fresh, malformedEvidence, sameName, signed, type Freshness as VerifyOptions, type RevocationError } from "./_internal/revocation.ts";
import { verifySigned, type Signed } from "./_internal/signature.ts";

export { RevocationError } from "./_internal/revocation.ts";
export type { Freshness as VerifyOptions } from "./_internal/revocation.ts";

/** A revoked serial number, with Unix time and optional RFC 5280 reason code. */
export interface Entry {
  /** Decimal serial number of the revoked certificate. */
  readonly serialNumber: string;
  /** When it was revoked, in Unix seconds. */
  readonly revokedAt: number;
  /** CRLReason code (RFC 5280, section 5.3.1), such as 1 for keyCompromise. */
  readonly reason?: number;
}

/** Parsed, unverified list. Keep its backing bytes unchanged. */
export interface List extends Signed {
  /** DER of the issuer name. */
  readonly issuerDer: Uint8Array;
  /** When the list was issued, in Unix seconds. */
  readonly thisUpdate: number;
  /** When the next list is due, in Unix seconds. Absent lists expire after `maxAge`. */
  readonly nextUpdate?: number;
  /** CRLNumber, when present. */
  readonly number?: bigint;
  /** Revoked certificates by decimal serial number. Use `lookup`. */
  readonly entries: ReadonlyMap<string, Entry>;
  /** Issuing distribution point restrictions. Absent for a list covering every certificate. */
  readonly scope?: Scope;
}

/** Distribution point and certificate type restrictions for a direct CRL. */
export interface Scope {
  /** Distribution point names as DER, with relative names resolved against the issuer. */
  readonly directories: readonly Uint8Array[];
  /** Distribution point URIs. */
  readonly uris: readonly string[];
  /** Restricts the list to CA or end-entity certificates. */
  readonly only?: "ca" | "user";
}

const relative = /* @__PURE__ */ Result.fn(function* relative(issuer: Uint8Array, rdn: Uint8Array) {
  const fields = yield* Der.parse(issuer).flatMap(Der.children);
  return yield* Der.encode(A.sequence(...fields.map(field => A.raw(field.raw)), A.raw(rdn)));
});

const scopeOf = Result.fn(function* (bytes: Uint8Array, issuer: Uint8Array) {
  const directories: Uint8Array[] = [], uris: string[] = [];
  let only: Scope["only"];
  for (const field of yield* Der.parse(bytes).flatMap(root => sequence(root, 1, 2))) {
    if (field.tag === 0xa0 && !only && !directories.length && !uris.length) {
      const name = yield* Der.explicit(field, 0);
      if (name.tag === 0xa1) {
        const rdn = new Uint8Array(name.raw);
        rdn[0] = 0x31;
        directories.push(yield* relative(issuer, rdn));
      } else if (name.tag === 0xa0) {
        for (const item of yield* Der.children(name)) {
          if (item.tag === 0xa4) directories.push((yield* Der.explicit(item, 4)).raw);
          else if (item.tag === 0x86 && item.content.every(byte => byte < 128))
            uris.push(yield* Utf8.decode(item.content).mapError(() => failure("Unsupported", "Unsupported issuing distribution point name")));
          else return Result.error(failure("Unsupported", "Unsupported issuing distribution point name"));
        }
      }
      if (!directories.length && !uris.length) return malformed(name, "Missing issuing distribution point name");
    } else if (!only && (field.tag === 0x81 || field.tag === 0x82) && field.content.length === 1 && field.content[0] === 255) {
      only = field.tag === 0x81 ? "user" : "ca";
    } else return Result.error(failure("Unsupported", "Unsupported issuing distribution point restriction"));
  }
  return Result.ok({ directories, uris, only });
});

/**
 * Whether the list covers `cert`: same issuer, matching CA or end-entity scope, and a matching
 * distribution point. Check this before {@link lookup}. Signature and freshness are not checked.
 *
 * @example
 * ```ts
 * function covers(list: Crl.List, cert: X509.Certificate) {
 *   return Crl.appliesTo(list, cert); // false for a CA-only list and a leaf
 * }
 * ```
 * @category inspection
 */
export function appliesTo(list: List, cert: Certificate): boolean {
  if (!sameName(list.issuerDer, cert.issuerDer)) return false;
  const scope = list.scope;
  if (scope?.only && (scope.only === "ca") !== !!cert.basicConstraints?.ca) return false;
  const named = scope && (scope.directories.length || scope.uris.length);
  if (!cert.crlDistributionPoints) return !named;
  return cert.crlDistributionPoints.some(point => {
    if (point.crlIssuer || point.reasons) return false;
    if (!named) return true;
    if (point.relativeName) {
      const name = relative(cert.issuerDer, point.relativeName);
      return name.ok && scope.directories.some(der => sameName(der, name.value));
    }
    return point.fullName?.some(name => (name.type === "uri" && scope.uris.includes(name.value)) ||
      (name.type === "directory" && scope.directories.some(der => sameName(der, name.der))));
  });
}

/**
 * Read a CRL from DER or one `X509 CRL` PEM block. Nothing is verified.
 *
 * @returns The list, or a RevocationError: `Malformed` for invalid input and `Unsupported` for
 *   indirect, delta and reason-partitioned lists, which must not be treated as empty.
 * @example
 * ```ts
 * function count(pem: string) {
 *   return Crl.parse(pem).map(list => list.entries.size);
 * }
 * ```
 * @category parsing
 */
export const parse: (input: string | Uint8Array) => Result<List, RevocationError> = /* @__PURE__ */ Result.fn(function* parse(input: string | Uint8Array) {
  return yield* decode(input).mapError(malformedEvidence);
});

const decode = /* @__PURE__ */ Result.fn(function* (input: string | Uint8Array) {
  const bytes = typeof input === "string" ? yield* Pem.decode(input, "X509 CRL") : input;
  const [tbs, algorithm, signature] = yield* Der.parse(bytes).flatMap(root => sequence(root, 3));
  const fields = yield* sequence(tbs, 3, 7);
  let i = 0;
  const v2 = fields[0].tag === 2;
  if (v2 && (yield* Der.integer(fields[i++])) !== 1n) return malformed(tbs, "Invalid CRL version");
  if (fields.length < i + 3 || !equals(fields[i++].raw, algorithm.raw)) return malformed(tbs, "Invalid CRL signature algorithm");
  const issuer = fields[i++];
  yield* sequence(issuer, 1, Infinity);
  const thisUpdate = yield* time(fields[i++]);
  const nextUpdate = [23, 24].includes(fields[i]?.tag) ? yield* time(fields[i++]) : undefined;
  if (nextUpdate !== undefined && nextUpdate <= thisUpdate) return malformed(tbs, "Invalid CRL validity");
  const entries = new Map<string, Entry>();
  if (fields[i]?.tag === 0x30) {
    for (const item of yield* sequence(fields[i++], 1, Infinity)) {
      const [serial, date, extra] = yield* sequence(item, 2, v2 ? 3 : 2);
      const id = yield* Der.integer(serial);
      const serialNumber = id.toString();
      if (id < 0n || entries.has(serialNumber)) return malformed(item, "Invalid or duplicate revoked serial");
      const revokedAt = yield* time(date);
      let reason: number | undefined;
      if (extra) {
        const ext = yield* extensions(extra);
        if (ext.has(Oid.certificateIssuer)) return Result.error(failure("Unsupported", "Indirect CRL"));
        const value = ext.get(Oid.crlReason);
        if (value) reason = yield* Der.parse(value).flatMap(code);
        if (reason !== undefined && (reason === 7 || reason === 8 || reason > 10)) return malformed(item, "Invalid complete CRL reason");
      }
      entries.set(serialNumber, { serialNumber, revokedAt, reason });
    }
  }
  let number: bigint | undefined, scope: Scope | undefined;
  if (v2 && fields[i]) {
    const ext = yield* Der.explicit(fields[i++], 0).flatMap(root => extensions(root, Oid.issuingDistributionPoint));
    if (ext.has(Oid.deltaCrl)) return Result.error(failure("Unsupported", "Delta CRL"));
    const idp = ext.get(Oid.issuingDistributionPoint);
    if (idp) scope = yield* scopeOf(idp, issuer.raw);
    const value = ext.get(Oid.crlNumber);
    if (value) number = yield* Der.parse(value).flatMap(Der.integer);
    if (number !== undefined && number < 0n) return malformed(tbs, "Negative CRL number");
  }
  if (fields.length !== i) return malformed(tbs, "Unexpected CRL field");
  return Result.ok({ ...yield* signed(tbs, algorithm, signature), issuerDer: issuer.raw, thisUpdate, nextUpdate, entries, number, scope });
});

/**
 * Check that `issuer` signed the list and that it is fresh: the issuer name, `cRLSign` when
 * KeyUsage is present, `thisUpdate` to `nextUpdate` (or `maxAge`), and the signature.
 * Trust in `issuer` is the caller's, usually from `Chain.validate`.
 *
 * @param options - `now`, `maxAge` and the `X509.verify` options, such as `ecdsa` and `cache`.
 * @returns Ok(true) for a valid signature, Ok(false) for a mismatch, or a RevocationError:
 *   `WrongIssuer`, `Unauthorized`, `Stale` or `Signature`.
 * @example
 * ```ts
 * async function verified(list: Crl.List, issuer: X509.Certificate) {
 *   const result = await Crl.verify(list, issuer, { now: Date.now() / 1000 });
 *   return result.ok && result.value;
 * }
 * ```
 * @category verification
 */
export const verify: (list: List, issuer: Certificate, options?: VerifyOptions) => AsyncResult<boolean, RevocationError> =
  /* @__PURE__ */ Result.fn(async function* verify(list: List, issuer: Certificate, options: VerifyOptions = {}) {
    if (!sameName(list.issuerDer, issuer.subjectDer)) return Result.error(failure("WrongIssuer", "CRL issuer mismatch"));
    if (issuer.keyUsage && !issuer.keyUsage.includes("cRLSign")) return Result.error(failure("Unauthorized", "Missing cRLSign"));
    if (!fresh(list.thisUpdate, list.nextUpdate, options.now ?? Date.now() / 1000, options.maxAge))
      return Result.error(failure("Stale", "CRL outside its update interval"));
    return verifySigned("Crl.verify", list, issuer, options).mapError(cause => failure("Signature", "Cannot verify CRL", cause));
  });

/**
 * Find a revoked certificate by decimal serial number. This alone authenticates nothing: call
 * {@link verify} and {@link appliesTo} first.
 *
 * @returns The entry, or `undefined` when the serial number is not listed.
 * @example
 * ```ts
 * function revokedAt(list: Crl.List, cert: X509.Certificate) {
 *   return Crl.lookup(list, cert.serialNumber)?.revokedAt; // undefined if unlisted
 * }
 * ```
 * @category inspection
 */
export function lookup(list: List, serialNumber: string): Entry | undefined {
  return list.entries.get(serialNumber);
}
