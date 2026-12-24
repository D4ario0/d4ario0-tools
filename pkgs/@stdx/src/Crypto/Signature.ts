/**
 * Sign and verify UTF-8 text or bytes with Ed25519, ECDSA, RSA-PSS or RSASSA-PKCS1-v1_5.
 *
 * RSASSA-PKCS1-v1_5 is for interoperability (JWT RS256, XML-DSig, SAML). Generated RSA keys use
 * SHA-256. An imported key may also be bound to SHA-384, SHA-512 or, for legacy formats only,
 * SHA-1: import it with `KeyFormat.decode(…, { algorithm: { name: "RSASSA-PKCS1-v1_5", hash } })`.
 * @example
 * ```ts
 * import { Result } from "@d4ario0/stdx";
 * import { Signature } from "@d4ario0/stdx/crypto";
 *
 * const result = await Result.gen(async function* () {
 *   const keys = yield* Signature.generateKey();
 *   const signature = yield* Signature.sign("hello", keys.privateKey);
 *   return Signature.verify("hello", signature, keys.publicKey);
 * });
 * if (!result.ok) console.warn(result.error.reason._tag);
 * ```
 * @module
 */
import { Result } from "../Result.ts";
import { fail, input, native, provide, rsa, type KeyOptions } from "../_internal/crypto.ts";

/**
 * ECDSA uses P-256 and SHA-256. RSA-PSS uses SHA-256 with a 32-byte salt.
 * RSASSA-PKCS1-v1_5 uses the hash bound to the key: SHA-256 when generated here.
 * @category configuration
 */
export const Algorithm = /* @__PURE__ */ Object.freeze({
  Ed25519: "Ed25519", ECDSA: "ECDSA", RsaPss: "RSA-PSS", RsaPkcs1: "RSASSA-PKCS1-v1_5",
} as const);
export type Algorithm = typeof Algorithm[keyof typeof Algorithm];

/** Hashes accepted on an imported RSASSA-PKCS1-v1_5 key. SHA-1 is legacy interop only. */
const PKCS1_HASHES = ["SHA-1", "SHA-256", "SHA-384", "SHA-512"];

function parameters(operation: string, name: Algorithm) {
  switch (name) {
    case "Ed25519": return Result.ok({ name });
    case "ECDSA": return Result.ok({ name, namedCurve: "P-256" });
    case "RSA-PSS":
    case "RSASSA-PKCS1-v1_5": return Result.ok(rsa(name));
    default: return fail(operation, "UnsupportedAlgorithm", "Unknown signature algorithm");
  }
}

/**
 * Generate a signing key pair (Ed25519 by default). Private keys are non-extractable by default.
 *
 * @returns A key pair or a `CryptoError` if the provider is unavailable or rejects the parameters.
 * @category keys
 */
export const generateKey = (algorithm: Algorithm = "Ed25519", options: KeyOptions = {}) =>
  Result.gen(async function* () {
    const web = yield* provide("Signature.generateKey", options.provider);
    const params = yield* parameters("Signature.generateKey", algorithm);
    return native("Signature.generateKey", () => web.subtle.generateKey(
      params, options.extractable ?? false, ["sign", "verify"]) as Promise<CryptoKeyPair>);
  });

function scheme(operation: string, key: CryptoKey) {
  const { name } = key.algorithm;
  switch (name) {
    case "Ed25519": return Result.ok({ name });
    case "ECDSA":
      if ((key.algorithm as EcKeyAlgorithm).namedCurve === "P-256") return Result.ok({ name, hash: "SHA-256" });
      break;
    case "RSA-PSS":
      if ((key.algorithm as RsaHashedKeyAlgorithm).hash.name === "SHA-256") return Result.ok({ name, saltLength: 32 });
      break;
    case "RSASSA-PKCS1-v1_5":
      if (PKCS1_HASHES.includes((key.algorithm as RsaHashedKeyAlgorithm).hash.name)) return Result.ok({ name });
  }
  return fail(operation, "InvalidKey", "Incompatible signature key");
}

/**
 * Sign with a private key. ECDSA signatures use the raw r || s format.
 *
 * @returns Signature bytes or a `CryptoError` for an incompatible key or provider failure.
 * @category signing
 */
export const sign = (value: string | Uint8Array, key: CryptoKey, provider?: Crypto) =>
  Result.gen(async function* () {
    const web = yield* provide("Signature.sign", provider);
    const params = yield* scheme("Signature.sign", key);
    return native("Signature.sign", () => web.subtle.sign(params, key, input(value))).map(bytes => new Uint8Array(bytes));
  });

/**
 * Verify a signature with the corresponding public key.
 *
 * @returns `Ok(false)` for a mismatch or a `CryptoError` for an incompatible key or provider failure.
 * @category verification
 */
export const verify = (value: string | Uint8Array, signature: Uint8Array, key: CryptoKey, provider?: Crypto) =>
  Result.gen(async function* () {
    const web = yield* provide("Signature.verify", provider);
    const params = yield* scheme("Signature.verify", key);
    return native("Signature.verify",
      () => web.subtle.verify(params, key, input(signature), input(value)));
  });
