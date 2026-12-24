/**
 * Import and export native `CryptoKey`s in the formats other systems use: `raw` bytes, `spki` public
 * keys, `pkcs8` private keys, `jwk`, and `pem`. PEM here is unencrypted PKCS#8 for private keys and SPKI for
 * public keys.
 *
 * Export needs an extractable key, so create it with `extractable: true`. Import needs to know what the key
 * is for, so `decode` takes the `algorithm` and the allowed `usages`. For encrypted private keys, certificates
 * and keystores use `@d4ario0/pki`.
 *
 * @example
 * ```ts
 * import { Result } from "@d4ario0/stdx";
 * import { KeyFormat, Signature } from "@d4ario0/stdx/crypto";
 *
 * const result = await Result.gen(async function* () {
 *   const keys = yield* Signature.generateKey();
 *   const pem = yield* KeyFormat.encode(keys.publicKey, "pem");
 *   return KeyFormat.decode(pem, "pem", { algorithm: "Ed25519", usages: ["verify"] });
 * });
 * if (!result.ok) console.warn(result.error.reason._tag);
 * ```
 *
 * @module
 */
import * as Str from "../Str.ts";
import * as Base64 from "../Encoding/Base64.ts";
import { Result } from "../Result.ts";
import { CryptoError } from "./CryptoError.ts";
import { fail, input, native, provide, type KeyOptions } from "../_internal/crypto.ts";

/** Supported wire formats. Binary public and private keys use DER. */
export type Format = "raw" | "spki" | "pkcs8" | "pem" | "jwk";
/** Type of the encoded key in each format. */
export interface Encoded {
  raw: Uint8Array;
  spki: Uint8Array;
  pkcs8: Uint8Array;
  pem: string;
  jwk: JsonWebKey;
}

/** Native import parameters and permitted operations for the restored key. */
export interface ImportOptions extends KeyOptions {
  algorithm: AlgorithmIdentifier | RsaHashedImportParams | EcKeyImportParams | HmacImportParams;
  usages: readonly KeyUsage[];
}

/**
 * Export a key. PEM is available for public and private keys only.
 *
 * @returns The encoded key or a `CryptoError`, including `InvalidKey` for a non-extractable key or a secret key in PEM.
 * @category conversion
 */
export const encode = <F extends Format>(key: CryptoKey, format: F, provider?: Crypto) =>
  Result.gen(async function* () {
    const web = yield* provide("KeyFormat.encode", provider);
    if (!key.extractable) return fail("KeyFormat.encode", "InvalidKey", "Key is non-extractable");
    if (format === "jwk") {
      return native("KeyFormat.encode", () => web.subtle.exportKey("jwk", key)).map(jwk => jwk as Encoded[F]);
    }
    if (format === "pem") {
      if (key.type === "secret") return fail("KeyFormat.encode", "InvalidKey", "Expected an asymmetric key");
      const label = key.type === "public" ? "PUBLIC KEY" : "PRIVATE KEY";
      const der = yield* native("KeyFormat.encode",
        () => web.subtle.exportKey(key.type === "public" ? "spki" : "pkcs8", key));
      const body = Str.chunks(Base64.encode(new Uint8Array(der)), 64).getOrThrow().join("\n");
      return Result.ok(["-----BEGIN " + label + "-----", body, "-----END " + label + "-----"].join("\n") as Encoded[F]);
    }
    return native("KeyFormat.encode", () => web.subtle.exportKey(format, key))
      .map(bytes => new Uint8Array(bytes) as Encoded[F]);
  });

function parsePem(text: string) {
  const match = /^-----BEGIN (PUBLIC|PRIVATE) KEY-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END \1 KEY-----$/.exec(text.trim());
  if (!match) return fail("KeyFormat.decode", "InvalidKey", "Invalid PEM envelope");
  return Base64.decode(match[2]!.replace(/[\r\n]/g, ""))
    .map(bytes => ({ format: match[1] === "PUBLIC" ? "spki" : "pkcs8", bytes }) as const)
    .mapError(() => new CryptoError({
      operation: "KeyFormat.decode", kind: "InvalidKey", message: "KeyFormat.decode: Invalid PEM body",
    }));
}

/**
 * Import one key. Supply the expected algorithm and usages even for JWK and PEM.
 *
 * @returns A non-extractable key by default, or a `CryptoError` for malformed input or incompatible import options.
 * @category conversion
 */
export const decode = <F extends Format>(value: Encoded[NoInfer<F>], format: F, options: ImportOptions) =>
  Result.gen(async function* () {
    const web = yield* provide("KeyFormat.decode", options.provider);
    const { algorithm, extractable = false, usages } = options;
    if (format === "jwk") {
      return native("KeyFormat.decode",
        () => web.subtle.importKey("jwk", value as JsonWebKey, algorithm, extractable, [...usages]));
    }
    const data = format === "pem"
      ? yield* parsePem(value as string)
      : { format: format as "spki" | "pkcs8" | "raw", bytes: value as Uint8Array };
    return native("KeyFormat.decode",
      () => web.subtle.importKey(data.format, input(data.bytes), algorithm, extractable, [...usages]));
  });
