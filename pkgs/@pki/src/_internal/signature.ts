import { Result } from "@d4ario0/stdx/Result";
import * as Utf8 from "@d4ario0/stdx/Encoding/Utf8";
import * as Hex from "@d4ario0/stdx/Encoding/Hex";
import * as WebCrypto from "@d4ario0/stdx/Crypto/WebCrypto";
import { CryptoError } from "@d4ario0/stdx/Crypto/CryptoError";
import { fail, input, native } from "../_internal/crypto.ts";
import * as Der from "../Der.ts";
import * as Key from "../Key.ts";
import type { Certificate, VerifyOptions } from "../X509.ts";
import { Oid } from "./oid.ts";
import { sha256, Signature } from "./primitives.ts";
import { pssParameters, type Hash } from "./pss.ts";

export type Signed = Pick<Certificate, "signatureAlgorithm" | "signatureParameters" | "signature" | "tbs">;

type Scheme =
  | { readonly kind: "pkcs1"; readonly hash: Hash }
  | { readonly kind: "pss"; readonly hash: Hash; readonly mgfHash: Hash; readonly saltLength: number }
  | { readonly kind: "ecdsa"; readonly hash: Hash }
  | { readonly kind: "ed25519" };

const rsaHashes: Record<string, Hash> = {
  [Oid.sha1WithRsa]: "SHA-1", [Oid.sha256WithRsa]: "SHA-256", [Oid.sha384WithRsa]: "SHA-384", [Oid.sha512WithRsa]: "SHA-512",
};
const ecdsaHashes: Record<string, Hash> = {
  [Oid.ecdsaSha1]: "SHA-1", [Oid.ecdsaSha256]: "SHA-256", [Oid.ecdsaSha384]: "SHA-384", [Oid.ecdsaSha512]: "SHA-512",
};
const signers = { "P-256": "ECDSA-P256", "P-384": "ECDSA-P384", "P-521": "ECDSA-P521" } as const;

const scheme: (operation: string, certificate: Signed) => Result<Scheme, CryptoError> = /* @__PURE__ */ Result.fn(function* scheme(operation: string, certificate: Signed) {
  const { signatureAlgorithm: oid, signatureParameters: params } = certificate;
  const unexpected = () => fail(operation, "InvalidCertificate", "Unexpected signature algorithm parameters");
  if (Object.hasOwn(rsaHashes, oid)) {
    const absent = !params || (params.length === 2 && params[0] === 5 && params[1] === 0);
    if (!absent) return yield* unexpected();
    return { kind: "pkcs1", hash: rsaHashes[oid] } satisfies Scheme;
  }
  if (Object.hasOwn(ecdsaHashes, oid)) {
    if (params) return yield* unexpected();
    return { kind: "ecdsa", hash: ecdsaHashes[oid] } satisfies Scheme;
  }
  if (oid === Oid.ed25519) {
    if (params) return yield* unexpected();
    return { kind: "ed25519" } satisfies Scheme;
  }
  if (oid !== Oid.rsaPss) return yield* fail(operation, "UnsupportedAlgorithm", "Unsupported signature algorithm " + oid);
  if (!params) return yield* fail(operation, "InvalidCertificate", "RSA-PSS signatures need parameters");
  return yield* Der.parse(params).flatMap(element => pssParameters(element, operation))
    .map((pss): Scheme => ({ kind: "pss", ...pss }))
    .mapError(error => error instanceof CryptoError ? error
      : new CryptoError({ operation, kind: "InvalidCertificate", cause: error, message: `${operation}: ${error.message}` }));
});

/** Options for {@link signatureCache}. */
export interface CacheOptions {
  /** Most signatures to remember, from 1 to 1,000,000. Defaults to 1,024. */
  readonly maxEntries?: number;
}

/**
 * A bounded record of signatures that verified, shared across calls through the `cache`
 * option. Entries are keyed by a SHA-256 over the signed bytes, signature, algorithm and signer
 * key, so a hit is exactly the same check. Only the signature is remembered: validity periods,
 * freshness, nonces and every other condition are checked again on each call.
 */
export interface SignatureCache {
  /** The bound given at creation. */
  readonly maxEntries: number;
  /** Number of remembered signatures. */
  readonly size: number;
  /** Forget everything, for example after changing trust anchors. */
  readonly clear: () => void;
}

const stores = new WeakMap<SignatureCache, Map<string, true>>();

/**
 * Create a bounded signature cache to reuse across requests, such as one per Worker isolate.
 * The least recently used entry is dropped when full.
 *
 * @returns A cache with no arguments. With options, a `Result` containing the cache or an
 *   `InvalidArgument` error if `maxEntries` is not an integer from 1 to 1,000,000.
 * @example
 * ```ts
 * const cache = X509.signatureCache({ maxEntries: 4096 }).getOrThrow();
 * cache.size; // 0
 * ```
 * @category configuration
 */
export function signatureCache(): SignatureCache;
export function signatureCache(options: CacheOptions): Result<SignatureCache, CryptoError>;
export function signatureCache(options?: CacheOptions): SignatureCache | Result<SignatureCache, CryptoError> {
  const maxEntries = options?.maxEntries ?? 1024;
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 1_000_000)
    return fail("X509.signatureCache", "InvalidArgument", "maxEntries must be an integer from 1 to 1,000,000");
  const entries = new Map<string, true>();
  const cache: SignatureCache = {
    maxEntries,
    get size() { return entries.size; },
    clear: () => entries.clear(),
  };
  stores.set(cache, entries);
  return options ? Result.ok(cache) : cache;
}

function cacheKey(signed: Signed, signer: Uint8Array, allowSha1: boolean) {
  const parts = [Utf8.encode(signed.signatureAlgorithm), signed.signatureParameters ?? new Uint8Array(),
    signed.tbs, signed.signature, signer, Uint8Array.of(allowSha1 ? 1 : 0)];
  const all = new Uint8Array(parts.reduce((n, part) => n + part.length + 4, 0));
  let offset = 0;
  for (const part of parts) {
    new DataView(all.buffer).setUint32(offset, part.length);
    all.set(part, offset + 4);
    offset += part.length + 4;
  }
  return Hex.encode(sha256(all));
}

/** DER ECDSA-Sig-Value to the fixed-size r || s that Web Crypto takes. Undefined when malformed. */
function rawEcdsa(signature: Uint8Array, size: number) {
  const parsed = Der.parse(signature).flatMap(root => Der.children(root));
  if (!parsed.ok || parsed.value.length !== 2) return undefined;
  const out = new Uint8Array(size * 2);
  for (const [i, part] of parsed.value.entries()) {
    const value = Der.integer(part);
    if (!value.ok || value.value < 1n) return undefined;
    const bytes = Der.unsigned(part);
    if (!bytes.ok) return undefined;
    const magnitude = bytes.value[0] === 0 ? bytes.value.subarray(1) : bytes.value;
    if (magnitude.length > size) return undefined;
    out.set(magnitude, size * (i + 1) - magnitude.length);
  }
  return out;
}

const sizes = { "P-256": 32, "P-384": 48, "P-521": 66 } as const;

export const verifySigned = /* @__PURE__ */ Result.fn(async function* verifySigned(operation: string, certificate: Signed, issuer: Certificate | Key.PublicKey, options: VerifyOptions) {
  const key = "type" in issuer ? issuer : issuer.publicKey;
  const store = options.cache ? stores.get(options.cache) : undefined;
  if (options.cache && !store) return fail(operation, "InvalidArgument", "Expected a cache from signatureCache");
  let id: string | undefined;
  if (store && key) {
    const spki = "type" in issuer ? Key.toSpki(issuer) : Result.ok(issuer.spki);
    if (spki.ok) {
      id = cacheKey(certificate, spki.value, !!options.allowSha1);
      if (store.delete(id)) {
        store.set(id, true);
        return Result.ok(true);
      }
    }
  }
  const result = await check(operation, certificate, key, options);
  if (store && id && result.ok && result.value) {
    store.set(id, true);
    if (store.size > options.cache!.maxEntries) store.delete(store.keys().next().value!);
  }
  return result;
});

const check = Result.fn(async function* (operation: string, certificate: Signed, key: Key.PublicKey | undefined, options: VerifyOptions) {
  if (!key) return fail(operation, "UnsupportedAlgorithm", "Unsupported issuer key algorithm");
  const plan = yield* scheme(operation, certificate);
  if (plan.kind !== "ed25519" && plan.hash === "SHA-1" && (plan.kind === "ecdsa" || !options.allowSha1))
    return fail(operation, "UnsupportedAlgorithm", "SHA-1 signatures are not accepted");
  const wrongKey = () => fail(operation, "InvalidKey", "Issuer key cannot make this signature");
  const { tbs, signature } = certificate;
  if (plan.kind === "ed25519") {
    if (key.type !== "Ed25519") return wrongKey();
    return Signature.verify("Ed25519", key.key, tbs, signature);
  }
  if (plan.kind === "ecdsa") {
    if (key.type !== "EC") return wrongKey();
    if (options.ecdsa === "web") {
      const raw = rawEcdsa(signature, sizes[key.curve]);
      if (!raw) return Result.ok(false);
      const web = yield* WebCrypto.get(options.provider, operation);
      const spki = yield* Key.toSpki(key);
      const algorithm = { name: "ECDSA", namedCurve: key.curve };
      const imported = yield* native(operation, () => web.subtle.importKey("spki", spki, algorithm, false, ["verify"]));
      return native(operation, () => web.subtle.verify({ name: "ECDSA", hash: plan.hash }, imported, raw, input(tbs)));
    }
    if (options.ecdsa !== undefined && options.ecdsa !== "sync") return fail(operation, "InvalidArgument", 'ecdsa is "sync" or "web"');
    return Signature.verify(signers[key.curve], key.point, tbs, signature,
      { hash: plan.hash as Exclude<Hash, "SHA-1">, format: "der" });
  }
  if (key.type !== "RSA" && key.type !== "RSA-PSS") return wrongKey();
  if (plan.kind === "pkcs1" && key.type === "RSA-PSS") return wrongKey();
  if (plan.kind === "pss") {
    if (plan.mgfHash !== plan.hash) return fail(operation, "UnsupportedAlgorithm", "RSA-PSS with a different MGF1 hash");
    const limits = key.type === "RSA-PSS" ? key.parameters : undefined;
    if (limits && (limits.hash !== plan.hash || limits.mgfHash !== plan.mgfHash || plan.saltLength < limits.saltLength))
      return wrongKey();
  }
  // Web Crypto only imports rsaEncryption keys, so present RSA-PSS keys as plain RSA.
  const spki = yield* Key.toSpki({ type: "RSA", modulus: key.modulus, exponent: key.exponent });
  const web = yield* WebCrypto.get(options.provider, operation);
  const name = plan.kind === "pss" ? "RSA-PSS" : "RSASSA-PKCS1-v1_5";
  const imported = yield* native(operation, () =>
    web.subtle.importKey("spki", spki, { name, hash: plan.hash }, false, ["verify"]));
  const params = plan.kind === "pss" ? { name, saltLength: plan.saltLength } : { name };
  return native(operation, () => web.subtle.verify(params, imported, input(signature), input(tbs)));
});
