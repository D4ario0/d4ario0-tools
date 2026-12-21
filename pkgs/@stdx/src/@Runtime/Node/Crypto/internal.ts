import { createCipheriv, createDecipheriv } from "node:crypto";
import { Result } from "../../../Result.ts";
import { isError } from "../../../Data/TaggedErrors.ts";
import { CryptoError, type Reason } from "../../../Crypto/CryptoError.ts";
import * as Utf8 from "../../../Encoding/Utf8.ts";

/** Text is encoded as UTF-8. Bytes are used as they are. */
export type Input = string | Uint8Array;

/** Run one `node:crypto` call and turn a throw into a `CryptoError` classified from Node's error code. */
export const node = <T>(operation: string, fn: () => T, failure: Reason = "ProviderError"): Result<T, CryptoError> =>
  Result.try(fn, cause => {
    const code = isError(cause) && "code" in cause ? String(cause.code) : "";
    const kind: Reason =
      code === "ERR_CRYPTO_UNKNOWN_CIPHER" || code === "ERR_OSSL_EVP_UNSUPPORTED" || code === "ERR_OSSL_UNSUPPORTED"
        ? "UnsupportedAlgorithm"
        : code.startsWith("ERR_INVALID_ARG") || code === "ERR_CRYPTO_INVALID_KEYLEN" || code === "ERR_CRYPTO_INVALID_IV"
          ? "InvalidArgument"
          : failure;
    return new CryptoError({ operation, kind, cause, message: `node:crypto failed during ${operation}` });
  });

/** An expected failure detected here, such as an empty key. */
export const fail = (operation: string, kind: Reason, detail: string): Result<never, CryptoError> =>
  Result.error(new CryptoError({ operation, kind, message: `${operation}: ${detail}` }));

/**
 * Plain `Uint8Array` copy of a Node `Buffer`, so results never expose Buffer's pooled memory. The
 * source is zeroed after the copy: every buffer passed here is an intermediate that this module made.
 */
export const plain = (buffer: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(buffer);
  buffer.fill(0);
  return copy;
};

/** Concatenate cipher output into one plain array and zero the pieces. */
export const join = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
    part.fill(0);
  }
  return out;
};

export const bytes = (v: Input): Uint8Array => (typeof v === "string" ? Utf8.encode(v) : v);

/** Encrypt and decrypt with a CBC-mode block cipher. */
export interface Cbc {
  encrypt(key: Uint8Array, iv: Uint8Array, data: Input): Result<Uint8Array<ArrayBuffer>, CryptoError>;
  decrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Result<Uint8Array<ArrayBuffer>, CryptoError>;
}

/** A PKCS#7-padded CBC cipher whose OpenSSL name depends on the key length. */
export const cbc = (operation: string, name: (keyLength: number) => string | undefined, ivLength: number): Cbc => {
  const make = (key: Uint8Array, iv: Uint8Array) => {
    const algorithm = name(key.length);
    return !algorithm ? fail(operation, "InvalidKey", `Unsupported key length ${key.length}`)
      : iv.length !== ivLength ? fail(operation, "InvalidArgument", `IV must be ${ivLength} bytes`)
      : Result.ok(algorithm);
  };
  return {
    encrypt: (key, iv, data) => make(key, iv).flatMap(algorithm =>
      node(`${operation}.encrypt`, () => {
        const c = createCipheriv(algorithm, key, iv);
        return join(c.update(bytes(data)), c.final());
      })),
    decrypt: (key, iv, data) => make(key, iv).flatMap(algorithm =>
      node(`${operation}.decrypt`, () => {
        const d = createDecipheriv(algorithm, key, iv);
        return join(d.update(data), d.final());
      }, "DecryptionFailed")),
  };
};
