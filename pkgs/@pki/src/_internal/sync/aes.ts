/** AES-CBC with PKCS#7 padding over noble, for PBES2 and legacy key files. @internal */
import { cbc } from "../../../../_internal/noble/ciphers/aes.ts";
import { Result } from "@d4ario0/stdx/result";
import { fail } from "../crypto.ts";
import { CryptoError } from "@d4ario0/stdx/crypto/crypto-error";
import { bytes, type Input } from "./hash.ts";

/** A cipher bound to one key and IV. Decrypt as often as needed, encrypt once. */
export interface Cbc {
  /** Encrypt once. Reusing this IV returns a `CryptoError` with reason `InvalidArgument`. */
  encrypt(data: Input): Result<Uint8Array<ArrayBuffer>, CryptoError>;
  /** Decrypt padded bytes. Bad padding or incomplete blocks return a `CryptoError` with reason `InvalidArgument`. */
  decrypt(ciphertext: Uint8Array): Result<Uint8Array<ArrayBuffer>, CryptoError>;
}

/** Same as {@link Cbc}, returned by {@link aesCbc}. */
export type AesCbc = Cbc;

function bind(
  operation: string,
  encrypt: (data: Uint8Array) => Uint8Array<ArrayBuffer>,
  decrypt: (data: Uint8Array) => Uint8Array<ArrayBuffer> | undefined,
): Result<Cbc, CryptoError> {
  let consumed = false;
  const badCiphertext = () => new CryptoError({
    operation: operation + ".decrypt", kind: "InvalidArgument", message: "Ciphertext could not be decrypted",
  });
  return Result.ok<Cbc>({
    encrypt(data) {
      if (consumed) return fail(operation + ".encrypt", "InvalidArgument", "Encryption requires a fresh IV");
      consumed = true;
      return Result.try(() => encrypt(bytes(data)), cause => new CryptoError({
        operation: operation + ".encrypt", kind: "ProviderError", cause, message: "Encryption failed",
      }));
    },
    decrypt(data) {
      return Result.try(() => decrypt(data), badCiphertext).flatMap(plain =>
        plain === undefined ? Result.error(badCiphertext()) : Result.ok(plain));
    },
  });
}

/**
 * Bind an AES key of 16, 24 or 32 bytes and a 16-byte IV.
 *
 * @returns A {@link Cbc}, or a CryptoError with kind `InvalidKey` or `InvalidArgument`.
 * @category encryption
 */
export const aesCbc: (key: Uint8Array, iv: Uint8Array) => Result<AesCbc, CryptoError> =
  /* @__PURE__ */ Result.fn(function* aesCbc(key: Uint8Array, iv: Uint8Array) {
  const operation = "Legacy.Cipher.aesCbc";
  if (![16, 24, 32].includes(key.length)) return yield* fail(operation, "InvalidKey", "AES keys are 16, 24 or 32 bytes");
  if (iv.length !== 16) return yield* fail(operation, "InvalidArgument", "AES-CBC needs a 16-byte IV");
  return yield* bind(operation, data => cbc(key, iv).encrypt(data), data => cbc(key, iv).decrypt(data));
});
