/** Synchronous ECDSA (P-256, P-384, P-521) and Ed25519 over noble, with raw or DER signatures. @internal */
import { ed25519 } from "../../../../_internal/noble/curves/ed25519.ts";
import * as Obj from "@d4ario0/stdx/obj";
import { Result } from "@d4ario0/stdx/result";
import type { CryptoError } from "@d4ario0/stdx/crypto/crypto-error";
import { fail } from "../crypto.ts";
import { bytes, sha256, sha384, sha512, type Input } from "./hash.ts";
import { attempt, bytes32, nist, nistPrivate, nistPublic, provider, type KeyPair, type NistCurve } from "./curves.ts";

export type { KeyPair };

/** Supported signature algorithms. */
export type Algorithm = "Ed25519" | "ECDSA-P256" | "ECDSA-P384" | "ECDSA-P521";

/** Message digests for ECDSA. */
export type Hash = "SHA-256" | "SHA-384" | "SHA-512";

/** ECDSA options. Ed25519 has no options and rejects them. */
export interface Options {
  /**
   * Digest of the message. Defaults to the curve's own: SHA-256 for P-256, SHA-384 for P-384 and
   * SHA-512 for P-521. Certificates may pair them differently, such as P-256 with SHA-384.
   */
  readonly hash?: Hash;
  /** `"raw"` r ‖ s, the Web Crypto and JOSE format (default), or `"der"`, the X.509 and CMS format. */
  readonly format?: "raw" | "der";
}

const curves: Record<Exclude<Algorithm, "Ed25519">, NistCurve> = {
  "ECDSA-P256": "P-256", "ECDSA-P384": "P-384", "ECDSA-P521": "P-521",
};
const digests = { "SHA-256": sha256, "SHA-384": sha384, "SHA-512": sha512 } as const;

type Resolved =
  | { readonly kind: "ed25519" }
  | { readonly kind: "ecdsa"; readonly curve: (typeof nist)[NistCurve]["curve"]; readonly digest: (data: Input) => Uint8Array; readonly der: boolean };

const resolve: (operation: string, algorithm: Algorithm, options?: Options) => Result<Resolved, CryptoError> =
  /* @__PURE__ */ Result.fn(function* resolve(operation: string, algorithm: Algorithm, options: Options = {}) {
  if (algorithm === "Ed25519") {
    if (options.hash === undefined && options.format === undefined) return { kind: "ed25519" } satisfies Resolved as Resolved;
    return yield* fail(operation, "InvalidArgument", "Ed25519 has no hash or format options");
  }
  if (!Obj.has(curves, algorithm)) return yield* fail(operation, "UnsupportedAlgorithm", "Unknown signature algorithm");
  const { curve, hash: standard } = nist[curves[algorithm]];
  const hash = options.hash ?? standard;
  if (!Obj.has(digests, hash)) return yield* fail(operation, "UnsupportedAlgorithm", "Expected SHA-256, SHA-384 or SHA-512");
  const format = options.format ?? "raw";
  if (format !== "raw" && format !== "der") return yield* fail(operation, "InvalidArgument", 'Expected the "raw" or "der" format');
  return { kind: "ecdsa", curve, digest: digests[hash], der: format === "der" } satisfies Resolved as Resolved;
});

/**
 * Generate a key pair from the platform's secure random source.
 *
 * @param algorithm - Ed25519 by default.
 * @returns The private and public key bytes. NIST public keys are uncompressed SEC1 points.
 *   A `CryptoError` reports unavailable randomness or key generation failure.
 * @example
 * ```ts
 * const pair = Signature.generateKey("ECDSA-P256").getOrThrow();
 * pair.publicKey.length; // 65
 * ```
 * @category keys
 */
export const generateKey = Result.fn("Signature.generateKey")(function* (algorithm: Algorithm = "Ed25519") {
  const operation = "Signature.generateKey";
  const spec = yield* resolve(operation, algorithm);
  yield* provider(operation);
  return attempt<KeyPair>(operation, "ProviderError", "Key generation failed", () => {
    if (spec.kind === "ed25519") {
      const { secretKey, publicKey } = ed25519.keygen();
      return { privateKey: secretKey, publicKey };
    }
    const privateKey = spec.curve.utils.randomSecretKey();
    return { privateKey, publicKey: spec.curve.getPublicKey(privateKey, false) };
  });
});

/**
 * Derive the public key that belongs to a private key.
 *
 * @param options - `compressed: true` returns a 33, 49 or 67-byte compressed point for NIST curves.
 * @returns The public key bytes, or a `CryptoError` for an invalid key or unsupported compression option.
 * @category keys
 */
export const publicKey = Result.fn("Signature.publicKey")(function* (
  algorithm: Algorithm, privateKey: Uint8Array, options: { compressed?: boolean } = {},
) {
  const operation = "Signature.publicKey";
  const spec = yield* resolve(operation, algorithm);
  if (spec.kind === "ed25519") {
    if (options.compressed !== undefined) return fail(operation, "InvalidArgument", "Ed25519 keys have one encoding");
    const seed = yield* bytes32(operation, privateKey, "Ed25519 private key");
    return attempt(operation, "InvalidKey", "Invalid Ed25519 private key", () => ed25519.getPublicKey(seed));
  }
  const scalar = yield* nistPrivate(operation, spec.curve, privateKey);
  return attempt(operation, "InvalidKey", "Invalid private key", () => spec.curve.getPublicKey(scalar, options.compressed === true));
});

/**
 * Sign text (as UTF-8) or bytes.
 *
 * @param options - ECDSA hash and output format. See {@link Options}.
 * @returns The signature: 64 bytes for Ed25519, r ‖ s or DER for ECDSA.
 *   A `CryptoError` reports invalid key material, incompatible options or signing failure.
 * @example
 * ```ts
 * const pair = Signature.generateKey("ECDSA-P256");
 * pair.flatMap(key => Signature.sign("ECDSA-P256", key.privateKey, "hello", { format: "der" }));
 * ```
 * @category signing
 */
export const sign = Result.fn("Signature.sign")(function* (
  algorithm: Algorithm, privateKey: Uint8Array, data: Input, options?: Options,
) {
  const operation = "Signature.sign";
  const spec = yield* resolve(operation, algorithm, options);
  if (spec.kind === "ed25519") {
    const seed = yield* bytes32(operation, privateKey, "Ed25519 private key");
    return attempt(operation, "ProviderError", "Signing failed", () => ed25519.sign(bytes(data), seed));
  }
  const scalar = yield* nistPrivate(operation, spec.curve, privateKey);
  return attempt(operation, "ProviderError", "Signing failed", () =>
    spec.curve.sign(spec.digest(data), scalar, { prehash: false, format: spec.der ? "der" : "compact" }));
});

/**
 * Verify a signature over text (as UTF-8) or bytes.
 *
 * @param options - The hash and format the signature was made with. See {@link Options}.
 * @returns Ok(true) for a valid signature and Ok(false) for any mismatch, including a malformed
 *   signature. An invalid public key is an InvalidKey error.
 * @category verification
 */
export const verify = Result.fn("Signature.verify")(function* (
  algorithm: Algorithm, publicKey: Uint8Array, data: Input, signature: Uint8Array, options?: Options,
) {
  const operation = "Signature.verify";
  const spec = yield* resolve(operation, algorithm, options);
  if (!(signature instanceof Uint8Array)) return fail(operation, "InvalidArgument", "Expected signature bytes");
  if (spec.kind === "ed25519") {
    const key = yield* bytes32(operation, publicKey, "Ed25519 public key");
    yield* attempt(operation, "InvalidKey", "Invalid Ed25519 public key", () => ed25519.Point.fromBytes(key, false));
    return Result.ok(safely(() => ed25519.verify(signature, bytes(data), key, { zip215: false })));
  }
  const key = yield* nistPublic(operation, spec.curve, publicKey);
  const digest = spec.digest(data);
  return Result.ok(safely(() =>
    spec.curve.verify(signature, digest, key, { prehash: false, lowS: false, format: spec.der ? "der" : "compact" })));
});

// noble throws for wrongly sized or undecodable signatures. Those are mismatches, not errors.
function safely(check: () => boolean) {
  try {
    return check();
  } catch {
    return false;
  }
}
