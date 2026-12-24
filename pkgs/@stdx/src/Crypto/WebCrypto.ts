/**
 * Find the platform's Web Crypto provider. Every function in `Crypto` takes an optional `provider`, and
 * when you pass none it calls `get()`, which resolves `globalThis.crypto` at the time of the call. Nothing is
 * installed globally and there is no fallback source of randomness: if the platform has no Web Crypto,
 * `get()` returns a `CryptoError` with reason `ProviderUnavailable` and so does the operation.
 *
 * Pass a `provider` explicitly in tests, or when your runtime exposes Web Crypto somewhere other than
 * the global. Which algorithms work still depends on the host.
 *
 * @example
 * ```ts
 * import * as WebCrypto from "@d4ario0/stdx/crypto/web-crypto";
 * const available = WebCrypto.get().ok;
 * ```
 *
 * @module
 */
import { Result } from "../Result.ts";
import { CryptoError } from "./CryptoError.ts";

/** Options shared by operations that create or import keys. */
export interface KeyOptions {
  /** Allow export or wrapping of the secret or private key. Defaults to false. */
  extractable?: boolean;
  /** Override the platform provider for this call. */
  provider?: Crypto;
}

/**
 * Resolve the Web Crypto provider for this call.
 *
 * @param provider - A `Crypto` to use instead of `globalThis.crypto`.
 * @param operation - The operation to name in the error, for callers that resolve the provider on
 *   behalf of their own API. Defaults to `"WebCrypto.get"`.
 * @returns The supplied provider or `globalThis.crypto`, or a `CryptoError` with reason `ProviderUnavailable` if it lacks `subtle`.
 * @example
 * ```ts
 * const providerFor = (options: { provider?: Crypto }) => WebCrypto.get(options.provider, "Token.sign"); // Err names Token.sign
 * ```
 * @category configuration
 */
export function get(provider?: Crypto, operation = "WebCrypto.get"): Result<Crypto, CryptoError> {
  const web = provider ?? globalThis.crypto;
  return web?.subtle
    ? Result.ok(web)
    : Result.error(new CryptoError({
      operation, kind: "ProviderUnavailable", message: `${operation}: Web Crypto unavailable`,
    }));
}
