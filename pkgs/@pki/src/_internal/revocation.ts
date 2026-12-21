import { Result } from "@d4ario0/stdx/Result";
import { TaggedError } from "@d4ario0/stdx/Data/TaggedErrors";
import * as Der from "../Der.ts";
import type { Certificate, VerifyOptions } from "../X509.ts";
import { malformed, sequence } from "./asn1.ts";
import { nameChecks } from "./names.ts";
import type { Signed } from "./signature.ts";

/**
 * Evidence could not establish a status. A verified revocation is a successful status, not an error.
 * Inspect `reason`: `Stale` evidence can be refetched, while `Signature` or `Unauthorized` evidence
 * should not be trusted from that source.
 *
 * @example
 * ```ts
 * async function stale(list: Crl.List, issuer: X509.Certificate) {
 *   const result = await Crl.verify(list, issuer);
 *   return !result.ok && result.error.reason === "Stale";
 * }
 * ```
 * @category errors
 */
export class RevocationError extends TaggedError("RevocationError")<{
  message: string;
  reason: "Malformed" | "ResponderError" | "Unsupported" | "WrongIssuer" | "Unauthorized" | "Signature" | "Stale" | "Nonce" | "NoMatch";
  cause?: unknown;
}> {}

export function failure(reason: RevocationError["reason"], message: string, cause?: unknown) {
  return new RevocationError({ reason, message, cause });
}

export function malformedEvidence(error: { message: string }) {
  return error instanceof RevocationError ? error : failure("Malformed", error.message, error);
}

export interface Freshness extends VerifyOptions {
  /** Unix seconds. Defaults to the current time. */
  readonly now?: number;
  /** Maximum age in seconds. Without nextUpdate the default is 24 hours. */
  readonly maxAge?: number;
}

export function fresh(update: number, next: number | undefined, now: number, maxAge?: number) {
  if (!Number.isFinite(now) || now < update || (next !== undefined && now >= next)) return false;
  if (maxAge === undefined && next !== undefined) return true;
  return Number.isFinite(maxAge ?? 86400) && now - update <= (maxAge ?? 86400);
}

export function sameName(a: Uint8Array, b: Uint8Array) {
  const names = nameChecks(), left = names.key(a);
  return !!left && left === names.key(b);
}

export const keyBits = /* @__PURE__ */ Result.fn(function* keyBits(cert: Certificate) {
  const root = yield* Der.parse(cert.spki);
  const [, bits] = yield* sequence(root, 2);
  return (yield* Der.bitString(bits)).bytes;
});

export const signed: (tbs: Der.Element, algorithm: Der.Element, signature: Der.Element) => Result<Signed, Der.MalformedDer> = /* @__PURE__ */ Result.fn(function* signed(tbs: Der.Element, algorithm: Der.Element, signature: Der.Element) {
  const [oid, params] = yield* sequence(algorithm, 1, 2);
  const bits = yield* Der.bitString(signature);
  if (bits.unusedBits || !bits.bytes.length) return malformed(signature, "Invalid signature bits");
  return Result.ok({ tbs: tbs.raw, signatureAlgorithm: yield* Der.oid(oid), signatureParameters: params?.raw, signature: bits.bytes });
});

export function code(value: Der.Element) {
  return value.tag === 10 && value.content.length === 1 && value.content[0] < 128
    ? Result.ok(value.content[0]) : malformed(value, "Expected a small ENUMERATED");
}

// Only the CRL reader opts into a critical extension (IssuingDistributionPoint).
export const extensions = /* @__PURE__ */ Result.fn(function* extensions(root: Der.Element, supportedCritical?: string) {
  const values = new Map<string, Uint8Array>();
  for (const item of yield* sequence(root, 1, Infinity)) {
    const fields = yield* sequence(item, 2, 3);
    const oid = yield* Der.oid(fields[0]);
    if (values.has(oid)) return malformed(item, "Duplicate extension " + oid);
    if (fields.length === 3) {
      const flag = fields[1];
      if (flag.tag !== 1 || flag.content.length !== 1 || flag.content[0] !== 255) return malformed(flag, "Invalid critical flag");
      if (oid !== supportedCritical) return Result.error(failure("Unsupported", "Unsupported critical extension " + oid));
    }
    values.set(oid, yield* Der.octets(fields[fields.length - 1]));
  }
  return Result.ok(values);
});
