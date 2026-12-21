// Small CryptoError helpers for pki. Provider lookup is `WebCrypto.get(provider, operation)` and
// secret unwrapping is `Redacted.reveal`, both from `@d4ario0/stdx`.
import * as Utf8 from "@d4ario0/stdx/Encoding/Utf8";
import { Result, type AsyncResult } from "@d4ario0/stdx/Result";
import { CryptoError, type Reason } from "@d4ario0/stdx/Crypto/CryptoError";
export { CryptoError };

/** An expected failure that this library detects itself, such as an incompatible key. */
export const fail = (operation: string, kind: Reason, detail: string): Result<never, CryptoError> =>
  Result.error(new CryptoError({ operation, kind, message: `${operation}: ${detail}` }));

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

/** Accept a secret either plain or wrapped in `Redacted`. Named for `rg unredact`. */
export { reveal as unredact } from "@d4ario0/stdx/Logging/Redacted";
