import * as Redacted from "../Logging/Redacted.ts";
import * as Utf8 from "../Encoding/Utf8.ts";
import { Result, type AsyncResult } from "../Result.ts";

import { CryptoError, type Reason } from "../Crypto/CryptoError.ts";
import * as WebCrypto from "../Crypto/WebCrypto.ts";
export { CryptoError };
export type { KeyOptions } from "../Crypto/WebCrypto.ts";

/**
 * Supported SHA-2 algorithms for hashing and HMAC, as constants: `Algorithm.SHA256` is `"SHA-256"`.
 * The string literals are accepted everywhere the constants are.
 */
export const Algorithm = /* @__PURE__ */ Object.freeze({
  SHA256: "SHA-256",
  SHA384: "SHA-384",
  SHA512: "SHA-512",
} as const);
export type Algorithm = (typeof Algorithm)[keyof typeof Algorithm];

export const supported = (algorithm: string): algorithm is Algorithm =>
  algorithm === "SHA-256" || algorithm === "SHA-384" || algorithm === "SHA-512";

/** An expected failure that this library detects itself, such as an incompatible key. */
export const fail = (operation: string, kind: Reason, detail: string): Result<never, CryptoError> =>
  Result.error(new CryptoError({ operation, kind, message: `${operation}: ${detail}` }));

/** Resolve the provider. A missing provider is a `ProviderUnavailable` failure of `operation`. */
export const provide = (operation: string, provider?: Crypto): Result<Crypto, CryptoError> =>
  WebCrypto.get(provider, operation);

/** Run one Web Crypto call and turn a rejection into a `CryptoError`, classified from the exception. */
export const native = <T>(operation: string, fn: () => Promise<T>): AsyncResult<T, CryptoError> =>
  Result.try(fn, cause => new CryptoError({ operation, cause, message: `Web Crypto failed during ${operation}` }));

/** Web Crypto rejects SharedArrayBuffer. Preserve the visible range of typed array views. */
export const input = (v: string | Uint8Array): Uint8Array<ArrayBuffer> => {
  if (typeof v === "string") return Utf8.encode(v);
  return v.buffer instanceof ArrayBuffer
    ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
    : new Uint8Array(v);
};

export type AesSize = 128 | 192 | 256;
export const rsa = (name: "RSA-PSS" | "RSA-OAEP" | "RSASSA-PKCS1-v1_5") => ({
  name,
  modulusLength: 3072,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
});

/** Reject a key whose algorithm is not one of `names`. */
export function checkKey(operation: string, key: CryptoKey, ...names: string[]): Result<CryptoKey, CryptoError> {
  return names.includes(key.algorithm.name)
    ? Result.ok(key)
    : fail(operation, "InvalidKey", "Incompatible key algorithm");
}

export function aes(operation: string, name: string, length: AesSize): Result<{ name: string; length: AesSize }, CryptoError> {
  return [128, 192, 256].includes(length)
    ? Result.ok({ name, length })
    : fail(operation, "InvalidArgument", "Invalid AES key length");
}

/**
 * Accept a secret either plain or wrapped in `Redacted`. Public entry points call this once, so
 * every place a wrapped secret is read stays one `rg unredact` away.
 */
export const unredact = Redacted.reveal;
