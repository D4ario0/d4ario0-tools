/** RSASSA-PSS parameters (RFC 4055), shared by keys and certificate signatures. @internal */
import { Result } from "@d4ario0/stdx/result";
import type { CryptoError } from "@d4ario0/stdx/crypto/crypto-error";
import { fail } from "../_internal/crypto.ts";
import * as Der from "../Der.ts";
import { malformed, sequence } from "./asn1.ts";
import { Oid } from "./oid.ts";

/** Digests named in RSA-PSS parameters and certificate signatures. */
export type Hash = "SHA-1" | "SHA-256" | "SHA-384" | "SHA-512";

/** RSASSA-PSS restrictions from RFC 4055. Absent fields default to SHA-1 and a 20-byte salt. */
export interface PssParameters {
  /** Message digest. */
  readonly hash: Hash;
  /** Digest used by the MGF1 mask generation function. */
  readonly mgfHash: Hash;
  /** Salt length in bytes. For a key, the minimum its signatures may use. */
  readonly saltLength: number;
}

type Failure = Der.MalformedDer | CryptoError;

export const hashOids: Record<Hash, string> = {
  "SHA-1": Oid.sha1, "SHA-256": Oid.sha256, "SHA-384": Oid.sha384, "SHA-512": Oid.sha512,
};
const hashes = new Map(Object.entries(hashOids).map(([hash, oid]) => [oid, hash as Hash]));
const unsupported = (operation: string, what: string) => fail(operation, "UnsupportedAlgorithm", "Unsupported " + what);

const hashAlgorithm = Result.fn(function* (element: Der.Element, operation: string) {
  const [id, params] = yield* sequence(element, 1, 2);
  if (params && params.tag !== 5) return malformed(params, "Unexpected hash parameters");
  const oid = yield* Der.oid(id);
  const hash = hashes.get(oid);
  return hash ? Result.ok(hash) : unsupported(operation, "hash " + oid);
});

/** Read RSASSA-PSS-params. */
export const pssParameters: (element: Der.Element, operation: string) => Result<PssParameters, Failure> = /* @__PURE__ */ Result.fn(function* pssParameters(element: Der.Element, operation: string) {
  const fields = yield* sequence(element, 0, 4);
  let hash: Hash = "SHA-1", mgfHash: Hash = "SHA-1", saltLength = 20, last = -1;
  for (const field of fields) {
    const tag = field.tag - 0xa0;
    if (tag < 0 || tag > 3 || tag <= last) return malformed(field, "Invalid RSASSA-PSS parameters");
    last = tag;
    const inner = yield* Der.explicit(field, tag);
    if (tag === 0) {
      hash = yield* hashAlgorithm(inner, operation);
    } else if (tag === 1) {
      const [id, params] = yield* sequence(inner, 2);
      const mgf = yield* Der.oid(id);
      if (mgf !== Oid.mgf1) return unsupported(operation, "mask generation function " + mgf);
      mgfHash = yield* hashAlgorithm(params, operation);
    } else {
      const value = yield* Der.integer(inner);
      if (tag === 2 && (value < 0n || value > 1024n)) return malformed(inner, "Invalid RSA-PSS salt length");
      if (tag === 3 && value !== 1n) return malformed(inner, "Invalid RSA-PSS trailer field");
      if (tag === 2) saltLength = Number(value);
    }
  }
  return Result.ok({ hash, mgfHash, saltLength });
});

