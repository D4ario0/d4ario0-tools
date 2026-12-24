/** PBKDF2 over any `Hasher`, for PBES2. @internal */
import { pbkdf2 as noblePbkdf2 } from "../../../../_internal/noble/hashes/pbkdf2.ts";
import type { Redacted } from "@d4ario0/stdx/Logging/Redacted";
import { Result } from "@d4ario0/stdx/Result";
import { CryptoError } from "@d4ario0/stdx/Crypto/CryptoError";
import { unredact } from "../crypto.ts";
import { bytes, type Hasher, type Input } from "./hash.ts";

/** Derive `length` bytes (default 32). Invalid parameters, which noble reports by throwing, are `InvalidArgument`. */
export function pbkdf2(
  hash: Hasher, password: Input | Redacted<Input>, options: { salt: Input; iterations: number; length?: number },
): Result<Uint8Array<ArrayBuffer>, CryptoError> {
  const operation = "Kdf.pbkdf2";
  return Result.try(
    () => noblePbkdf2(hash.raw, bytes(unredact(password)), bytes(options.salt),
      { c: options.iterations, dkLen: options.length ?? 32 }) as Uint8Array<ArrayBuffer>,
    cause => new CryptoError({ operation, kind: "InvalidArgument", cause, message: `${operation}: invalid derivation parameters` }),
  );
}
