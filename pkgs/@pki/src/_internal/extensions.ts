/** Distinguished names and certificate extensions, shared by X509 and Csr. @internal */
import * as Utf16 from "@d4ario0/stdx/Encoding/Utf16";
import * as Utf8 from "@d4ario0/stdx/Encoding/Utf8";
import { toBigInt } from "@d4ario0/stdx/Bytes";
import { Result } from "@d4ario0/stdx/Result";
import * as Hex from "@d4ario0/stdx/Encoding/Hex";
import { CryptoError } from "@d4ario0/stdx/Crypto/CryptoError";
import * as Ip from "@d4ario0/stdx/Net/Ip";
import * as Der from "../Der.ts";
import type {
  AuthorityKeyId, Certificate, DistributionPoint, Extension, GeneralName, Policy, QcStatement,
} from "../X509.ts";
import { malformed, sequence } from "./asn1.ts";
import { Oid } from "./oid.ts";

export const usages = [
  "digitalSignature", "nonRepudiation", "keyEncipherment", "dataEncipherment", "keyAgreement",
  "keyCertSign", "cRLSign", "encipherOnly", "decipherOnly",
] as const;

export const reasons = [
  "unused", "keyCompromise", "cACompromise", "affiliationChanged", "superseded",
  "cessationOfOperation", "certificateHold", "privilegeWithdrawn", "aACompromise",
] as const;

export type Failure = Der.MalformedDer | CryptoError;
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
export type Extensions = Mutable<Pick<Certificate, "keyUsage" | "extendedKeyUsage" | "basicConstraints" | "subjectAltName" |
  "issuerAltName" | "subjectKeyId" | "authorityKeyId" | "crlDistributionPoints" | "authorityInfoAccess" | "policies" |
  "nameConstraints" | "qcStatements">>;

export const invalid = (message: string, cause?: unknown) => new CryptoError({
  operation: "X509.parse", kind: "InvalidCertificate", message, cause,
});

const names: Record<string, string> = {
  "2.5.4.3": "CN", "2.5.4.6": "C", "2.5.4.7": "L", "2.5.4.8": "ST", "2.5.4.9": "STREET",
  "2.5.4.10": "O", "2.5.4.11": "OU", "0.9.2342.19200300.100.1.1": "UID", "0.9.2342.19200300.100.1.25": "DC",
};

function attribute(oid: string, value: Der.Element) {
  const name = Object.hasOwn(names, oid) ? names[oid] : undefined;
  if (!name || ![12, 18, 19, 20, 22, 30].includes(value.tag))
    return Result.ok(oid + "=#" + Hex.encode(value.raw));
  // TeletexString (20) is read as Latin-1, the usual interpretation; `@d4ario0/stdx` has no Latin-1 decoder.
  const decoded = value.tag === 20 ? Result.ok(Array.from(value.content, byte => String.fromCharCode(byte)).join(""))
    : value.tag === 30 ? Utf16.decode(value.content, { endian: "be", keepBom: true })
    : Utf8.decode(value.content, { keepBom: true });
  if (!decoded.ok) return Result.error(invalid("Invalid distinguished name string", decoded.error));
  return Result.try(() => {
    const text = decoded.value;
    const escaped = text.replace(/^[ #]| $|[,+="\\<>;]|[\x00-\x1f\x7f]/g, char =>
      "\\" + (char < " " || char === "\x7f" ? Hex.encode(char) : char));
    return name + "=" + escaped;
  }, cause => invalid("Invalid distinguished name string", cause));
}

export const distinguishedName = /* @__PURE__ */ Result.fn(function* distinguishedName(element: Der.Element, allowEmpty: boolean) {
  const sets = yield* sequence(element, allowEmpty ? 0 : 1, Infinity);
  const rdns: string[] = [];
  for (const set of sets) {
    if (set.tag !== 0x31) return Result.error(invalid("Expected name attribute set"));
    const attributes = yield* Der.children(set);
    if (!attributes.length) return Result.error(invalid("Empty name attribute set"));
    const parts: string[] = [];
    for (const item of attributes) {
      const [type, value] = yield* sequence(item, 2);
      const oid = yield* Der.oid(type);
      parts.push(yield* attribute(oid, value));
    }
    rdns.push(parts.join("+"));
  }
  return Result.ok(rdns.reverse().join(","));
});

/** Read an IMPLICIT primitive value by restoring its universal tag. */
export const retag = (element: Der.Element, tag: number) => {
  const bytes = new Uint8Array(element.raw);
  bytes[0] = tag;
  return Der.parse(bytes);
};

function ascii(element: Der.Element): Result<string, Failure> {
  const text = Utf8.decode(element.content);
  return text.ok && element.content.every(byte => byte < 0x80) ? Result.ok(text.value) : malformed(element, "Expected an ASCII name");
}

function address(element: Der.Element, range: boolean): Result<string, Failure> {
  const bytes = element.content;
  if (!range) return Ip.fromBytes(bytes).map(Ip.format).mapError(() => malformed(element, "Invalid IP address length").error);
  // Name constraints should not set bits outside the mask, but some do. Clear them before reading.
  const copy = new Uint8Array(bytes), size = copy.length / 2;
  for (let i = 0; i < size; i++) copy[i] &= copy[size + i] ?? 0;
  return Ip.fromMaskBytes(copy).map(Ip.formatNetwork).mapError(() => malformed(element, "Invalid IP address range").error);
}

export const generalName: (element: Der.Element, range?: boolean) => Result<GeneralName, Failure> = /* @__PURE__ */ Result.fn(function* generalName(element: Der.Element, range: boolean = false) {
  switch (element.tag) {
    case 0xa0: {
      const [type, value] = yield* Der.children(element);
      if (!type || !value) return malformed(element, "Invalid otherName");
      return Result.ok({ type: "other", oid: yield* Der.oid(type), value: (yield* Der.explicit(value, 0)).raw } as const);
    }
    case 0x81: return Result.ok({ type: "email", value: yield* ascii(element) } as const);
    case 0x82: return Result.ok({ type: "dns", value: yield* ascii(element) } as const);
    case 0x86: return Result.ok({ type: "uri", value: yield* ascii(element) } as const);
    case 0x87: return Result.ok({ type: "ip", value: yield* address(element, range) } as const);
    case 0xa4: {
      const name = yield* Der.explicit(element, 4);
      return Result.ok({ type: "directory", value: yield* distinguishedName(name, true), der: name.raw } as const);
    }
    case 0x88: return Result.ok({ type: "registeredId", value: yield* retag(element, 6).flatMap(Der.oid) } as const);
    case 0xa3:
    case 0xa5: return Result.ok({ type: "unsupported", der: element.raw } as const);
    default: return malformed(element, "Unknown GeneralName");
  }
});

const generalNames = Result.fn(function* (element: Der.Element) {
  const list: GeneralName[] = [];
  for (const item of yield* Der.children(element)) list.push(yield* generalName(item));
  return Result.ok(list);
});

function namedBits<T extends string>(bits: { bytes: Uint8Array; unusedBits: number }, labels: readonly T[]) {
  const { bytes, unusedBits } = bits;
  const count = bytes.length * 8 - unusedBits;
  if (!count || count > labels.length || unusedBits > 7 || !(bytes[bytes.length - 1] & (1 << unusedBits)))
    return undefined;
  return labels.filter((_, i) => (bytes[i >> 3] & (128 >> (i % 8))) !== 0);
}

const nonEmpty = (element: Der.Element) => sequence(element, 1, Infinity);

export function boolean(element: Der.Element): Result<boolean, Failure> {
  if (element.tag !== 1 || element.content.length !== 1 || (element.content[0] !== 0 && element.content[0] !== 0xff))
    return malformed(element, "Expected BOOLEAN");
  return Result.ok(element.content[0] === 0xff);
}

/** Read one understood extension into `into`. Returns false for an OID this module does not handle. */
const extension = Result.fn(function* (oid: string, root: Der.Element, into: Extensions) {
  switch (oid) {
    case Oid.keyUsage: {
      const usage = namedBits(yield* Der.bitString(root), usages);
      if (!usage) return malformed(root, "Invalid KeyUsage bits");
      into.keyUsage = usage;
      break;
    }
    case Oid.extKeyUsage: {
      const purposes: string[] = [];
      for (const item of yield* nonEmpty(root)) purposes.push(yield* Der.oid(item));
      into.extendedKeyUsage = purposes;
      break;
    }
    case Oid.basicConstraints: {
      const fields = yield* sequence(root, 0, 2);
      let i = 0, ca = false;
      if (fields[i]?.tag === 1) ca = yield* boolean(fields[i++]);
      let pathLength: number | undefined;
      if (fields[i]) {
        const value = yield* Der.integer(fields[i++]);
        if (value < 0n || value > 0x7fffffffn) return malformed(root, "Invalid path length");
        pathLength = Number(value);
      }
      if (i !== fields.length) return malformed(root, "Invalid BasicConstraints");
      into.basicConstraints = pathLength === undefined ? { ca } : { ca, pathLength };
      break;
    }
    case Oid.subjectAltName:
    case Oid.issuerAltName: {
      yield* nonEmpty(root);
      const names = yield* generalNames(root);
      if (oid === Oid.subjectAltName) into.subjectAltName = names;
      else into.issuerAltName = names;
      break;
    }
    case Oid.subjectKeyIdentifier:
      into.subjectKeyId = yield* Der.octets(root);
      break;
    case Oid.authorityKeyIdentifier: {
      const id: Mutable<AuthorityKeyId> = {};
      let last = -1;
      for (const field of yield* sequence(root, 0, 3)) {
        const tag = field.tag & 0x1f;
        if (tag <= last || ![0x80, 0xa1, 0x82].includes(field.tag)) return malformed(field, "Invalid AuthorityKeyIdentifier");
        last = tag;
        if (tag === 0) id.keyId = field.content;
        else if (tag === 1) id.issuer = yield* generalNames(field);
        else id.serialNumber = toBigInt(yield* retag(field, 2).flatMap(Der.unsigned)).toString();
      }
      into.authorityKeyId = id;
      break;
    }
    case Oid.crlDistributionPoints: {
      const points: DistributionPoint[] = [];
      for (const item of yield* nonEmpty(root)) {
        const point: Mutable<DistributionPoint> = {};
        let last = -1;
        for (const field of yield* sequence(item, 0, 3)) {
          const tag = field.tag & 0x1f;
          if (tag <= last || ![0xa0, 0x81, 0xa2].includes(field.tag)) return malformed(field, "Invalid DistributionPoint");
          last = tag;
          if (tag === 0) {
            const name = yield* Der.explicit(field, 0);
            if (name.tag === 0xa0) point.fullName = yield* generalNames(name);
            else if (name.tag === 0xa1) point.relativeName = (yield* retag(name, 0x31)).raw;
            else return malformed(name, "Invalid DistributionPointName");
          } else if (tag === 1) {
            const bits = yield* retag(field, 3).flatMap(Der.bitString);
            const covered = namedBits(bits, reasons);
            if (!covered) return malformed(field, "Invalid revocation reasons");
            point.reasons = covered;
          } else {
            point.crlIssuer = yield* generalNames(field);
          }
        }
        points.push(point);
      }
      into.crlDistributionPoints = points;
      break;
    }
    case Oid.authorityInfoAccess: {
      const access = { ocsp: [] as string[], caIssuers: [] as string[] };
      for (const item of yield* nonEmpty(root)) {
        const [method, location] = yield* sequence(item, 2);
        const kind = yield* Der.oid(method);
        const name = yield* generalName(location);
        if (name.type !== "uri") continue;
        if (kind === Oid.ocsp) access.ocsp.push(name.value);
        else if (kind === Oid.caIssuers) access.caIssuers.push(name.value);
      }
      into.authorityInfoAccess = access;
      break;
    }
    case Oid.certificatePolicies: {
      const policies: Policy[] = [];
      for (const item of yield* nonEmpty(root)) {
        const [id, qualifiers] = yield* sequence(item, 1, 2);
        const cps: string[] = [];
        for (const qualifier of qualifiers ? yield* nonEmpty(qualifiers) : []) {
          const [kind, value] = yield* sequence(qualifier, 1, 2);
          if ((yield* Der.oid(kind)) === Oid.cps && value?.tag === 22) cps.push(yield* ascii(value));
        }
        policies.push({ oid: yield* Der.oid(id), cps });
      }
      into.policies = policies;
      break;
    }
    case Oid.nameConstraints: {
      const constraints = { permitted: [] as GeneralName[], excluded: [] as GeneralName[] };
      let last = -1;
      for (const field of yield* sequence(root, 1, 2)) {
        if ((field.tag !== 0xa0 && field.tag !== 0xa1) || (field.tag & 1) <= last)
          return malformed(field, "Invalid NameConstraints");
        last = field.tag & 1;
        const target = last ? constraints.excluded : constraints.permitted;
        for (const subtree of yield* Der.children(field)) {
          const [base, ...bounds] = yield* sequence(subtree, 1, 3);
          // RFC 5280 requires minimum 0 and no maximum. Accept an explicit, non-DER zero minimum.
          if (bounds.length > 1 || (bounds[0] && (bounds[0].tag !== 0x80 || bounds[0].content.some(byte => byte !== 0))))
            return malformed(subtree, "Name constraints must not set a minimum or maximum");
          target.push(yield* generalName(base, true));
        }
        if (!target.length) return malformed(field, "Empty GeneralSubtrees");
      }
      into.nameConstraints = constraints;
      break;
    }
    case Oid.qcStatements: {
      const statements: QcStatement[] = [];
      for (const item of yield* nonEmpty(root)) {
        const [id, info] = yield* sequence(item, 1, 2);
        statements.push(info ? { oid: yield* Der.oid(id), info: info.raw } : { oid: yield* Der.oid(id) });
      }
      into.qcStatements = statements;
      break;
    }
    default:
      return Result.ok(false);
  }
  return Result.ok(true);
});

export const extensions = /* @__PURE__ */ Result.fn(function* extensions(list: Der.Element) {
  const entries = yield* sequence(list, 1, Infinity);
  const all: Extension[] = [];
  const unhandledCritical: string[] = [];
  const parsed: Extensions = {};
  for (const entry of entries) {
    const fields = yield* sequence(entry, 2, 3);
    const oid = yield* Der.oid(fields[0]);
    if (all.some(extension => extension.oid === oid)) return Result.error(invalid("Duplicate certificate extension"));
    // DER omits the DEFAULT FALSE, so a present flag must be TRUE.
    if (fields.length === 3 && (fields[1].tag !== 1 || fields[1].content.length !== 1 || fields[1].content[0] !== 255))
      return Result.error(invalid("Invalid critical extension flag"));
    const critical = fields.length === 3;
    const value = yield* Der.octets(fields[fields.length - 1]);
    all.push({ oid, critical, value });
    const handled = yield* Der.parse(value).flatMap(root => extension(oid, root, parsed))
      .mapError(cause => invalid("Invalid extension " + oid, cause));
    if (critical && !handled) unhandledCritical.push(oid);
  }
  return Result.ok({ extensions: all, unhandledCritical, ...parsed });
});
