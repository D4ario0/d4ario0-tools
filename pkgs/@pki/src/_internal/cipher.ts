/** Portable 3DES-CBC and RC2-CBC for opening old PKCS#12 files. @internal */
import * as Utf8 from "@d4ario0/stdx/Encoding/Utf8";
import * as Num from "@d4ario0/stdx/Num";
import { Result } from "@d4ario0/stdx/Result";
import { CryptoError } from "@d4ario0/stdx/Crypto/CryptoError";
import { fail } from "../_internal/crypto.ts";
import { decrypt64, encrypt64, type Block64 } from "./cbc64.ts";
import { rc2 } from "./rc2.ts";
import { tripleDes } from "./tripleDes.ts";

/** A cipher bound to one key and IV. Decrypt as often as needed, encrypt once. */
export interface Cbc {
  /** Single use. Bind a fresh IV before encrypting another message. */
  encrypt(data: string | Uint8Array): Result<Uint8Array<ArrayBuffer>, CryptoError>;
  /** Bad padding and incomplete ciphertext both return InvalidArgument. */
  decrypt(ciphertext: Uint8Array): Result<Uint8Array<ArrayBuffer>, CryptoError>;
}

const bind = /* @__PURE__ */ Result.fn(function* bind(operation: string, iv: Uint8Array, make: () => Block64) {
  if (iv.length !== 8) return yield* fail(operation, "InvalidArgument", "Expected an 8-byte IV");
  let consumed = false;
  const badCiphertext = () => new CryptoError({
    operation: operation + ".decrypt", kind: "InvalidArgument", message: "Ciphertext could not be decrypted",
  });
  const cbc: Cbc = {
    encrypt(data) {
      if (consumed) return fail(operation + ".encrypt", "InvalidArgument", "Encryption requires a fresh IV");
      consumed = true;
      return Result.try(() => encrypt64(make, iv, typeof data === "string" ? Utf8.encode(data) : data), cause => new CryptoError({
        operation: operation + ".encrypt", kind: "ProviderError", cause, message: "Encryption failed",
      }));
    },
    decrypt(data) {
      return Result.try(() => decrypt64(make, iv, data), badCiphertext).flatMap(plain =>
        plain === undefined ? Result.error(badCiphertext()) : Result.ok(plain));
    },
  };
  return cbc;
});

/**
 * Two-key (16 bytes) or three-key (24 bytes) EDE 3DES with an 8-byte IV.
 * Its 64-bit block makes long messages unsafe. Use it only to read existing data.
 */
export const tripleDesCbc = /* @__PURE__ */ Result.fn(function* tripleDesCbc(key: Uint8Array, iv: Uint8Array) {
  const operation = "Pkcs12.tripleDesCbc";
  if (key.length !== 16 && key.length !== 24) return yield* fail(operation, "InvalidKey", "Expected 16 or 24 key bytes");
  return yield* bind(operation, iv, () => tripleDes(key));
});

/**
 * RC2 with an 8-byte IV. Effective strength defaults to the supplied key's bit length.
 * RC2 is broken. Old PKCS#12 files encrypt certificates with 40-bit RC2.
 */
export const rc2Cbc = /* @__PURE__ */ Result.fn(function* rc2Cbc(
  key: Uint8Array, iv: Uint8Array, options: { effectiveKeyBits?: number } = {},
) {
  const operation = "Pkcs12.rc2Cbc";
  if (!key.length || key.length > 128) return yield* fail(operation, "InvalidKey", "Expected 1 to 128 key bytes");
  const bits = options.effectiveKeyBits ?? key.length * 8;
  if (!Num.isSafeInteger(bits) || !Num.isBetween(bits, { min: 1, max: 1024 }))
    return yield* fail(operation, "InvalidArgument", "Expected 1 to 1024 effective key bits");
  return yield* bind(operation, iv, () => rc2(key, bits));
});
