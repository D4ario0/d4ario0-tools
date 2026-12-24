/** X25519 and ECDH key generation and public key derivation over noble. @internal */
import { x25519 } from "../../../../_internal/noble/curves/ed25519.ts";
import * as Obj from "@d4ario0/stdx/obj";
import { Result } from "@d4ario0/stdx/result";
import type { CryptoError } from "@d4ario0/stdx/crypto/crypto-error";
import { fail } from "../crypto.ts";
import { attempt, bytes32, nist, nistPrivate, nistPublic, provider, type KeyPair, type NistCurve } from "./curves.ts";

export type { KeyPair };

/** Supported agreement algorithms. */
export type Algorithm = "X25519" | "ECDH-P256" | "ECDH-P384" | "ECDH-P521";

const curves: Record<Exclude<Algorithm, "X25519">, NistCurve> = {
  "ECDH-P256": "P-256", "ECDH-P384": "P-384", "ECDH-P521": "P-521",
};

function curve(operation: string, algorithm: Algorithm) {
  if (algorithm === "X25519") return Result.ok(undefined);
  return Obj.has(curves, algorithm)
    ? Result.ok(nist[curves[algorithm]].curve)
    : fail(operation, "UnsupportedAlgorithm", "Unknown key agreement algorithm");
}

/**
 * Generate a key pair from the platform's secure random source.
 *
 * @param algorithm - X25519 by default.
 * @returns The private and public key bytes. NIST public keys are uncompressed SEC1 points.
 *   A `CryptoError` reports unavailable randomness or key generation failure.
 * @category keys
 */
export const generateKey = Result.fn("KeyAgreement.generateKey")(function* (algorithm: Algorithm = "X25519") {
  const operation = "KeyAgreement.generateKey";
  const spec = yield* curve(operation, algorithm);
  yield* provider(operation);
  return attempt<KeyPair>(operation, "ProviderError", "Key generation failed", () => {
    if (!spec) {
      const { secretKey, publicKey } = x25519.keygen();
      return { privateKey: secretKey, publicKey };
    }
    const privateKey = spec.utils.randomSecretKey();
    return { privateKey, publicKey: spec.getPublicKey(privateKey, false) };
  });
});

/**
 * Derive the public key that belongs to a private key.
 *
 * @param options - `compressed: true` returns a compressed point for NIST curves.
 *
 * @returns Public key bytes or a `CryptoError` with reason `InvalidKey` for an invalid private key.
 * @category keys
 */
export const publicKey = Result.fn("KeyAgreement.publicKey")(function* (
  algorithm: Algorithm, privateKey: Uint8Array, options: { compressed?: boolean } = {},
) {
  const operation = "KeyAgreement.publicKey";
  const spec = yield* curve(operation, algorithm);
  if (!spec) {
    if (options.compressed !== undefined) return fail(operation, "InvalidArgument", "X25519 keys have one encoding");
    const scalar = yield* bytes32(operation, privateKey, "X25519 private key");
    return attempt(operation, "InvalidKey", "Invalid X25519 private key", () => x25519.getPublicKey(scalar));
  }
  const scalar = yield* nistPrivate(operation, spec, privateKey);
  return attempt(operation, "InvalidKey", "Invalid private key", () => spec.getPublicKey(scalar, options.compressed === true));
});

export { uncompressedPoint } from "./curves.ts";
