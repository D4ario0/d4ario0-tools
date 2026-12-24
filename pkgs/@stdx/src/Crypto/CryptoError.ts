/**
 * Shared errors for cryptographic operations. Inspect `reason._tag` to handle
 * a failure, and use `operation` to identify the call that failed.
 *
 * @example
 * ```ts
 * import { Aead, isCryptoError } from "@d4ario0/stdx/crypto";
 *
 * const key = await Aead.key(new Uint8Array(3));
 * if (!key.ok && isCryptoError(key.error)) console.warn(key.error.operation); // "Aead.key"
 * ```
 * @module
 */
import { TaggedError, isError } from "../Data/TaggedErrors.ts";

/** Stable failure categories independent of the provider's exception messages. */
export type Reason =
  | "InvalidArgument" | "InvalidKey" | "UnsupportedAlgorithm" | "ProviderUnavailable"
  | "IntegrityFailed" | "InvalidCertificate" | "DecryptionFailed" | "UnwrapFailed" | "InvalidPasswordHash" | "ProviderError";

/**
 * A failed operation, including its original exception when available.
 * @category errors
 */
export class CryptoError extends /* @__PURE__ */ TaggedError("Crypto.CryptoError")<{
  operation: string;
  message: string;
  /** The category, when this library detected the failure itself. Provider failures are classified from `cause`. */
  kind?: Reason;
  cause?: unknown;
}> {
  /** The stable category of this failure. Provider exceptions are classified by name, never by message. */
  get reason(): { readonly _tag: Reason } {
    if (this.kind) return { _tag: this.kind };
    const { cause, operation } = this;
    const name = isError(cause) || (typeof DOMException !== "undefined" && cause instanceof DOMException)
      ? cause.name : "";
    switch (name) {
      case "NotSupportedError": return { _tag: "UnsupportedAlgorithm" };
      case "InvalidAccessError":
      case "DataError": return { _tag: "InvalidKey" };
      case "TypeError":
      case "RangeError":
      case "SyntaxError": return { _tag: "InvalidArgument" };
      case "OperationError":
        if (operation.endsWith(".decrypt")) return { _tag: "DecryptionFailed" };
        if (operation.endsWith(".unwrap")) return { _tag: "UnwrapFailed" };
    }
    return { _tag: "ProviderError" };
  }
}

/**
 * Check for a Modus crypto error.
 * @category inspection
 */
export const isCryptoError = (v: unknown): v is CryptoError => v instanceof CryptoError;
