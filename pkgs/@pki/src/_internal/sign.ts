/** Signature creation for certificates and CSRs, the counterpart of signature.ts. @internal */
import * as WebCrypto from "@d4ario0/stdx/crypto/web-crypto";
import { Result } from "@d4ario0/stdx/result";
import { CryptoError } from "@d4ario0/stdx/crypto/crypto-error";
import { fail, input, native } from "../_internal/crypto.ts";
import * as Asn1 from "../Asn1.ts";
import * as Key from "../Key.ts";
import { Oid } from "./oid.ts";
import { Signature } from "./primitives.ts";
import { hashOids } from "./pss.ts";

/** Digests offered for new signatures. SHA-1 is never used to sign. */
export type SignHash = "SHA-256" | "SHA-384" | "SHA-512";

/** How to sign a certificate or request. Defaults follow the key. */
export interface SignOptions {
  /**
   * Digest for RSA and ECDSA. Defaults to SHA-256 for RSA and P-256, SHA-384 for P-384 and
   * SHA-512 for P-521. RSA-PSS keys with parameters always use their own digest. Ignored for Ed25519.
   */
  readonly hash?: SignHash;
  /** Sign with an `"RSA"` key using RSA-PSS instead of PKCS#1 v1.5. The salt length equals the digest size. */
  readonly pss?: boolean;
  /** Web Crypto provider for RSA. Defaults to `globalThis.crypto`. */
  readonly provider?: Crypto;
}

export interface Plan {
  /** The AlgorithmIdentifier written in the signed structure. */
  readonly algorithm: Asn1.Value;
  /** The message digest the scheme uses: SHA-512 for Ed25519, as RFC 8419 requires in CMS. */
  readonly hash: SignHash;
  readonly sign: (data: Uint8Array) => Promise<Result<Uint8Array, CryptoError>>;
}

const rsaOids: Record<SignHash, string> = {
  "SHA-256": Oid.sha256WithRsa, "SHA-384": Oid.sha384WithRsa, "SHA-512": Oid.sha512WithRsa,
};
const ecdsaOids: Record<SignHash, string> = {
  "SHA-256": Oid.ecdsaSha256, "SHA-384": Oid.ecdsaSha384, "SHA-512": Oid.ecdsaSha512,
};
const curveHashes = { "P-256": "SHA-256", "P-384": "SHA-384", "P-521": "SHA-512" } as const;
const signers = { "P-256": "ECDSA-P256", "P-384": "ECDSA-P384", "P-521": "ECDSA-P521" } as const;
const sizes: Record<SignHash, number> = { "SHA-256": 32, "SHA-384": 48, "SHA-512": 64 };
const hashes = ["SHA-256", "SHA-384", "SHA-512"];

const digest = (hash: string) => Asn1.sequence(Asn1.oid(hashOids[hash as SignHash]), Asn1.null());

function pssAlgorithm(hash: SignHash, saltLength: number) {
  return Asn1.sequence(Asn1.oid(Oid.rsaPss), Asn1.sequence(
    Asn1.explicit(0, digest(hash)),
    Asn1.explicit(1, Asn1.sequence(Asn1.oid(Oid.mgf1), digest(hash))),
    Asn1.explicit(2, Asn1.integer(saltLength))));
}

const done = <T>(value: Result<T, CryptoError>): Promise<Result<T, CryptoError>> => Promise.resolve(value);

/** Choose the signature algorithm for `key` without signing anything yet. */
export const plan: (operation: string, key: Key.PrivateKey, options?: SignOptions) => Result<Plan, CryptoError> = /* @__PURE__ */ Result.fn(function* plan(operation: string, key: Key.PrivateKey, options: SignOptions = {}) {
  if (!key?.publicKey || !(key.secret instanceof Uint8Array)) return yield* fail(operation, "InvalidKey", "Expected a private key");
  const { publicKey, secret } = key;
  if (options.hash !== undefined && !hashes.includes(options.hash))
    return yield* fail(operation, "UnsupportedAlgorithm", "Signing digests are SHA-256, SHA-384 and SHA-512");
  switch (publicKey.type) {
    case "Ed25519":
      return {
        algorithm: Asn1.sequence(Asn1.oid(Oid.ed25519)), hash: "SHA-512",
        sign: data => done(Signature.sign("Ed25519", secret, data)),
      } satisfies Plan;
    case "EC": {
      const hash = options.hash ?? curveHashes[publicKey.curve];
      return {
        algorithm: Asn1.sequence(Asn1.oid(ecdsaOids[hash])), hash,
        sign: data => done(Signature.sign(signers[publicKey.curve], secret, data, { hash, format: "der" })),
      } satisfies Plan;
    }
    case "RSA":
    case "RSA-PSS": {
      const limits = publicKey.type === "RSA-PSS" ? publicKey.parameters : undefined;
      let hash: SignHash = options.hash ?? "SHA-256";
      let saltLength = sizes[hash];
      if (limits) {
        if (limits.hash !== limits.mgfHash || !hashes.includes(limits.hash))
          return yield* fail(operation, "UnsupportedAlgorithm", "RSA-PSS key parameters cannot sign with SHA-2 and matching MGF1");
        if (options.hash !== undefined && options.hash !== limits.hash)
          return yield* fail(operation, "InvalidKey", "RSA-PSS key requires " + limits.hash);
        hash = limits.hash as SignHash;
        saltLength = Math.max(sizes[hash], limits.saltLength);
      }
      if (options.pss === false && publicKey.type === "RSA-PSS")
        return yield* fail(operation, "InvalidKey", "RSA-PSS keys cannot make PKCS#1 v1.5 signatures");
      const pss = publicKey.type === "RSA-PSS" || options.pss === true;
      const name = pss ? "RSA-PSS" : "RSASSA-PKCS1-v1_5";
      return {
        algorithm: pss ? pssAlgorithm(hash, saltLength) : Asn1.sequence(Asn1.oid(rsaOids[hash]), Asn1.null()), hash,
        sign: data => Result.gen(async function* () {
          // Web Crypto imports rsaEncryption PKCS#8 for both schemes.
          const pkcs8 = yield* Key.toPkcs8({
            publicKey: { type: "RSA", modulus: publicKey.modulus, exponent: publicKey.exponent }, secret,
          }).mapError(cause => new CryptoError({ operation, kind: "InvalidKey", cause, message: `${operation}: ${cause.message}` }));
          const web = WebCrypto.get(options.provider, operation);
          if (!web.ok) {
            pkcs8.fill(0);
            return web;
          }
          const imported = await native(operation, () =>
            web.value.subtle.importKey("pkcs8", pkcs8, { name, hash }, false, ["sign"]));
          pkcs8.fill(0);
          const handle = yield* imported;
          const params = pss ? { name, saltLength } : { name };
          const signature = yield* native(operation, () => web.value.subtle.sign(params, handle, input(data)));
          return Result.ok(new Uint8Array(signature));
        }),
      } satisfies Plan;
    }
    default:
      return yield* fail(operation, "UnsupportedAlgorithm", "X25519 keys cannot sign");
  }
});
