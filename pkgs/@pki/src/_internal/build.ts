/** ASN.1 values for names and extensions in new certificates and requests. @internal */
import { Result } from "@d4ario0/stdx/Result";
import { CryptoError } from "@d4ario0/stdx/Crypto/CryptoError";
import { fail } from "../_internal/crypto.ts";
import * as Ip from "@d4ario0/stdx/Net/Ip";
import * as Asn1 from "../Asn1.ts";
import * as Der from "../Der.ts";
import type {
  AuthorityInfoAccess, DistributionPoint, Extension, GeneralName, KeyUsage, NameConstraints, Policy,
} from "../X509.ts";
import { reasons, usages } from "./extensions.ts";
import { Oid } from "./oid.ts";
import { sha1 } from "./primitives.ts";

/** One attribute of a distinguished name. */
export interface NameAttribute {
  /** `CN`, `C`, `L`, `ST`, `STREET`, `O`, `OU`, `UID`, `DC`, or a dotted OID. */
  readonly type: string;
  /** The attribute value. Must not be empty. */
  readonly value: string;
}

/**
 * A distinguished name, either DER (such as a parsed `subjectDer`) or attributes in encoding
 * order, most significant first: `[{ type: "C", value: "US" }, { type: "CN", value: "example" }]`.
 * An inner array is a multi-valued RDN.
 */
export type Name = Uint8Array | readonly (NameAttribute | readonly NameAttribute[])[];

/** Extensions a new certificate or request can carry. Absent fields are not written. */
export interface Extensions {
  /** Written critical. */
  readonly basicConstraints?: { readonly ca: boolean; readonly pathLength?: number };
  /** Written critical. */
  readonly keyUsage?: readonly KeyUsage[];
  /** Purpose OIDs such as `X509.Purpose.serverAuth`. */
  readonly extendedKeyUsage?: readonly string[];
  /** Critical when the subject name is empty, as RFC 5280 requires. */
  readonly subjectAltName?: readonly GeneralName[];
  /** Written critical. IP ranges use prefix notation, such as `"10.0.0.0/8"`. */
  readonly nameConstraints?: NameConstraints;
  /** Where to fetch CRLs. Relative names are not supported. */
  readonly crlDistributionPoints?: readonly DistributionPoint[];
  /** OCSP responder and issuer certificate URIs. */
  readonly authorityInfoAccess?: AuthorityInfoAccess;
  /** CertificatePolicies with optional CPS URIs. */
  readonly policies?: readonly Policy[];
  /** Further extensions, written as given after the ones above. `value` is the DER inside the OCTET STRING. */
  readonly extra?: readonly Extension[];
}

type Failure = CryptoError | Der.InvalidValue | Der.MalformedDer;

const shortNames: Record<string, string> = {
  CN: "2.5.4.3", C: "2.5.4.6", L: "2.5.4.7", ST: "2.5.4.8", STREET: "2.5.4.9",
  O: "2.5.4.10", OU: "2.5.4.11", UID: "0.9.2342.19200300.100.1.1", DC: "0.9.2342.19200300.100.1.25",
};
const email = "1.2.840.113549.1.9.1";
const dotted = /^[0-2](\.(0|[1-9]\d*))+$/;

const attribute = /* @__PURE__ */ Result.fn(function* attribute(operation: string, item: NameAttribute) {
  if (typeof item?.type !== "string" || typeof item.value !== "string" || !item.value)
    return yield* fail(operation, "InvalidArgument", "Name attributes need a type and a non-empty value");
  const oid = Object.hasOwn(shortNames, item.type) ? shortNames[item.type] : dotted.test(item.type) ? item.type : undefined;
  if (!oid) return yield* fail(operation, "InvalidArgument", "Unknown name attribute " + item.type);
  if (oid === shortNames.C && !/^[A-Z]{2}$/.test(item.value))
    return yield* fail(operation, "InvalidArgument", "Country must be two capital letters");
  const value = oid === shortNames.C || oid === "2.5.4.5" ? Asn1.printableString(item.value)
    : oid === shortNames.DC || oid === email ? Asn1.ia5String(item.value) : Asn1.utf8String(item.value);
  return Asn1.sequence(Asn1.oid(oid), value);
});

/** A Name as an ASN.1 value. DER input is checked to be a SEQUENCE and copied unchanged. */
export const name = /* @__PURE__ */ Result.fn(function* name(operation: string, input: Name) {
  if (input instanceof Uint8Array) {
    const root = Der.parse(input);
    if (!root.ok || root.value.tag !== 0x30) return yield* fail(operation, "InvalidArgument", "Expected a DER Name");
    return Asn1.raw(input);
  }
  if (!Array.isArray(input)) return yield* fail(operation, "InvalidArgument", "Expected a Name");
  const rdns: Asn1.Value[] = [];
  for (const rdn of input as readonly (NameAttribute | readonly NameAttribute[])[]) {
    const items = Array.isArray(rdn) ? rdn as readonly NameAttribute[] : [rdn as NameAttribute];
    if (!items.length) return yield* fail(operation, "InvalidArgument", "Empty relative distinguished name");
    const values: Asn1.Value[] = [];
    for (const item of items) values.push(yield* attribute(operation, item));
    rdns.push(Asn1.set(...values));
  }
  return Asn1.sequence(...rdns);
});

/** Address text, or `address/prefix` when `range`, as GeneralName iPAddress bytes. */
export function ipBytes(text: string, range: boolean): Uint8Array | undefined {
  const bytes = range ? Ip.parseNetwork(text).map(Ip.toMaskBytes) : Ip.parse(text).map(address => address.bytes);
  return bytes.ok ? bytes.value : undefined;
}

const ascii = (text: unknown): text is string => typeof text === "string" && /^[\x00-\x7f]*$/.test(text);

export const generalName = /* @__PURE__ */ Result.fn(function* generalName(operation: string, item: GeneralName, range: boolean = false) {
  const bad = (what: string) => fail(operation, "InvalidArgument", "Invalid " + what + " name");
  switch (item?.type) {
    case "dns":
    case "email":
    case "uri": {
      if (!ascii(item.value) || (!item.value && !range)) return yield* bad(item.type);
      return Asn1.implicit({ email: 1, dns: 2, uri: 6 }[item.type], Asn1.ia5String(item.value));
    }
    case "ip": {
      const bytes = typeof item.value === "string" ? ipBytes(item.value, range) : undefined;
      if (!bytes) return yield* bad("IP address");
      return Asn1.implicit(7, Asn1.octetString(bytes));
    }
    case "directory": {
      if (!(item.der instanceof Uint8Array)) return yield* bad("directory");
      return Asn1.explicit(4, yield* name(operation, item.der));
    }
    case "registeredId":
      if (typeof item.value !== "string" || !dotted.test(item.value)) return yield* bad("registeredId");
      return Asn1.implicit(8, Asn1.oid(item.value));
    case "other":
      if (typeof item.oid !== "string" || !dotted.test(item.oid) || !(item.value instanceof Uint8Array)) return yield* bad("otherName");
      return Asn1.implicit(0, Asn1.sequence(Asn1.oid(item.oid), Asn1.explicit(0, Asn1.raw(item.value))));
    case "unsupported":
      if (!(item.der instanceof Uint8Array)) return yield* bad("GeneralName");
      return Asn1.raw(item.der);
    default:
      return yield* bad("GeneralName");
  }
});

const generalNames = Result.fn(function* (operation: string, items: readonly GeneralName[] | undefined, what: string) {
  if (!Array.isArray(items) || !items.length) return fail(operation, "InvalidArgument", what + " needs at least one name");
  const values: Asn1.Value[] = [];
  for (const item of items) values.push(yield* generalName(operation, item));
  return Result.ok(values);
});

/** Named BIT STRING with trailing zero bits removed, as DER requires. */
const namedBits = /* @__PURE__ */ Result.fn(function* namedBits(operation: string, names: readonly string[], labels: readonly string[], what: string) {
  if (!Array.isArray(names) || !names.length) return yield* fail(operation, "InvalidArgument", what + " needs at least one value");
  const indexes = names.map(item => labels.indexOf(item));
  if (indexes.some(i => i < 0)) return yield* fail(operation, "InvalidArgument", "Unknown " + what + " value");
  const last = Math.max(...indexes);
  const bytes = new Uint8Array((last >> 3) + 1);
  for (const i of indexes) bytes[i >> 3] |= 0x80 >> (i & 7);
  return Asn1.bitString(bytes, 7 - (last & 7));
});

const oidList = (operation: string, list: readonly string[], what: string) =>
  Array.isArray(list) && list.length && list.every(oid => typeof oid === "string" && dotted.test(oid))
    ? Result.ok(list.map(oid => Asn1.oid(oid))) : fail(operation, "InvalidArgument", "Invalid " + what);

/** Encode extensions in a fixed order. `emptySubject` makes SubjectAltName critical. */
export const extensionValues: (
  operation: string, input: Extensions, emptySubject: boolean, leading?: readonly Extension[],
) => Result<Asn1.Value[], Failure> = /* @__PURE__ */ Result.fn(function* extensionValues(
  operation: string, input: Extensions, emptySubject: boolean, leading: readonly Extension[] = [],
) {
  const list: { oid: string; critical: boolean; value: Asn1.Value | Uint8Array }[] =
    leading.map(item => ({ ...item }));
  const add = (oid: string, critical: boolean, value: Asn1.Value) => list.push({ oid, critical, value });
  const { basicConstraints: bc } = input;
  if (bc) {
    if (typeof bc.ca !== "boolean") return fail(operation, "InvalidArgument", "BasicConstraints needs ca");
    if (bc.pathLength !== undefined && (!bc.ca || !Number.isSafeInteger(bc.pathLength) || bc.pathLength < 0))
      return fail(operation, "InvalidArgument", "Path length needs a CA and a non-negative integer");
    const fields = bc.ca ? [Asn1.boolean(true)] : [];
    if (bc.pathLength !== undefined) fields.push(Asn1.integer(bc.pathLength));
    add(Oid.basicConstraints, true, Asn1.sequence(...fields));
  }
  if (input.keyUsage) add(Oid.keyUsage, true, yield* namedBits(operation, input.keyUsage, usages, "KeyUsage"));
  if (input.extendedKeyUsage)
    add(Oid.extKeyUsage, false, Asn1.sequence(...yield* oidList(operation, input.extendedKeyUsage, "ExtendedKeyUsage")));
  if (input.subjectAltName)
    add(Oid.subjectAltName, emptySubject, Asn1.sequence(...yield* generalNames(operation, input.subjectAltName, "SubjectAltName")));
  else if (emptySubject) return fail(operation, "InvalidArgument", "An empty subject needs SubjectAltName");
  if (input.nameConstraints) {
    const { permitted = [], excluded = [] } = input.nameConstraints;
    if (!permitted.length && !excluded.length) return fail(operation, "InvalidArgument", "NameConstraints needs a subtree");
    const fields: Asn1.Value[] = [];
    for (const [tag, names] of [[0, permitted], [1, excluded]] as const) {
      if (!names.length) continue;
      const subtrees: Asn1.Value[] = [];
      for (const item of names) subtrees.push(Asn1.sequence(yield* generalName(operation, item, true)));
      fields.push(Asn1.implicit(tag, Asn1.sequence(...subtrees)));
    }
    add(Oid.nameConstraints, true, Asn1.sequence(...fields));
  }
  if (input.crlDistributionPoints) {
    const points: Asn1.Value[] = [];
    if (!input.crlDistributionPoints.length) return fail(operation, "InvalidArgument", "CRLDistributionPoints needs a point");
    for (const point of input.crlDistributionPoints) {
      const fields: Asn1.Value[] = [];
      if (point.relativeName) return fail(operation, "UnsupportedAlgorithm", "Relative distribution point names are not supported");
      if (point.fullName)
        fields.push(Asn1.explicit(0, Asn1.implicit(0, Asn1.sequence(...yield* generalNames(operation, point.fullName, "fullName")))));
      if (point.reasons) fields.push(Asn1.implicit(1, yield* namedBits(operation, point.reasons, reasons, "reasons")));
      if (point.crlIssuer) fields.push(Asn1.implicit(2, Asn1.sequence(...yield* generalNames(operation, point.crlIssuer, "cRLIssuer"))));
      if (!fields.length) return fail(operation, "InvalidArgument", "Empty distribution point");
      points.push(Asn1.sequence(...fields));
    }
    add(Oid.crlDistributionPoints, false, Asn1.sequence(...points));
  }
  if (input.authorityInfoAccess) {
    const { ocsp = [], caIssuers = [] } = input.authorityInfoAccess;
    const access: Asn1.Value[] = [];
    for (const [oid, uris] of [[Oid.ocsp, ocsp], [Oid.caIssuers, caIssuers]] as const)
      for (const uri of uris) access.push(Asn1.sequence(Asn1.oid(oid), yield* generalName(operation, { type: "uri", value: uri })));
    if (!access.length) return fail(operation, "InvalidArgument", "AuthorityInfoAccess needs a URI");
    add(Oid.authorityInfoAccess, false, Asn1.sequence(...access));
  }
  if (input.policies) {
    if (!input.policies.length) return fail(operation, "InvalidArgument", "CertificatePolicies needs a policy");
    const policies: Asn1.Value[] = [];
    for (const policy of input.policies) {
      const [id] = yield* oidList(operation, [policy?.oid], "policy");
      const cps = policy.cps ?? [];
      if (!cps.every(ascii)) return fail(operation, "InvalidArgument", "Invalid CPS URI");
      policies.push(cps.length ? Asn1.sequence(id, Asn1.sequence(...cps.map(uri =>
        Asn1.sequence(Asn1.oid(Oid.cps), Asn1.ia5String(uri))))) : Asn1.sequence(id));
    }
    add(Oid.certificatePolicies, false, Asn1.sequence(...policies));
  }
  for (const item of input.extra ?? []) {
    if (!item || !dotted.test(item.oid) || !(item.value instanceof Uint8Array) || !Der.parse(item.value).ok)
      return fail(operation, "InvalidArgument", "Extensions need an OID and a DER value");
    list.push({ oid: item.oid, critical: !!item.critical, value: item.value });
  }
  const seen = new Set<string>();
  const values: Asn1.Value[] = [];
  for (const { oid, critical, value } of list) {
    if (seen.has(oid)) return fail(operation, "InvalidArgument", "Duplicate extension " + oid);
    seen.add(oid);
    const bytes = value instanceof Uint8Array ? value : yield* Der.encode(value);
    values.push(Asn1.sequence(Asn1.oid(oid), ...(critical ? [Asn1.boolean(true)] : []), Asn1.octetString(bytes)));
  }
  return Result.ok(values);
});

/** Keep `CryptoError`s and report DER failures as `kind` errors of `operation` (default: invalid argument). */
export function settle<T>(
  operation: string,
  result: Result<T, Failure>,
  kind: "InvalidArgument" | "InvalidKey" = "InvalidArgument",
): Result<T, CryptoError> {
  if (result.ok) return result;
  const error: Failure = result.error;
  return Result.error(error instanceof CryptoError ? error
    : new CryptoError({ operation, kind, cause: error, message: `${operation}: ${error.message}` }));
}

/** RFC 5280 method 1 key identifier: SHA-1 of the subjectPublicKey BIT STRING contents. */
export const keyId: (spki: Uint8Array) => Result<Uint8Array, Der.MalformedDer> = /* @__PURE__ */ Result.fn(function* keyId(spki: Uint8Array) {
  const root = yield* Der.parse(spki);
  const [, bits] = yield* Der.children(root);
  if (!bits) return yield* Result.error(new Der.MalformedDer({ offset: 0, message: "Expected SubjectPublicKeyInfo" }));
  const { bytes } = yield* Der.bitString(bits);
  return sha1(bytes);
});
