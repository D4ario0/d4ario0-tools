/** Key readers and writers behind `Key.ts`, with the provider-taking variants the runtime adapters use. @internal */
import * as WebCrypto from "@d4ario0/stdx/Crypto/WebCrypto";
import * as Num from "@d4ario0/stdx/Num";
import { equals, toBigInt } from "@d4ario0/stdx/Bytes";
import { Result, type AsyncResult } from "@d4ario0/stdx/Result";
import { CryptoError } from "@d4ario0/stdx/Crypto/CryptoError";
import type { Redacted } from "@d4ario0/stdx/Logging/Redacted";
import { fail, native, unredact } from "./crypto.ts";
import * as Asn1 from "../Asn1.ts";
import * as Der from "../Der.ts";
import * as Pem from "../Pem.ts";
import { malformed, positive, sequence } from "./asn1.ts";
import { Oid } from "./oid.ts";
import { derivations, pbes2Encrypt, portable, withWebPbkdf2, type Provider } from "./pbe.ts";
import { settle as settleDer } from "./build.ts";
import { hashOids, pssParameters, type Hash, type PssParameters } from "./pss.ts";
import { KeyAgreement, Signature, uncompressedPoint } from "./primitives.ts";

/** NIST curves for EC keys. */
export type Curve = "P-256" | "P-384" | "P-521";

export type { Hash, PssParameters } from "./pss.ts";

/**
 * A public key. Byte arrays are independent copies: unsigned big-endian RSA components, an
 * uncompressed SEC1 point for EC, and the raw 32 bytes for Ed25519 and X25519.
 */
export type PublicKey =
  | { readonly type: "RSA"; readonly modulus: Uint8Array; readonly exponent: Uint8Array }
  | {
    readonly type: "RSA-PSS"; readonly modulus: Uint8Array; readonly exponent: Uint8Array;
    /** Absent when the key does not restrict its signature parameters. */
    readonly parameters?: PssParameters;
  }
  | { readonly type: "EC"; readonly curve: Curve; readonly point: Uint8Array }
  | { readonly type: "Ed25519"; readonly key: Uint8Array }
  | { readonly type: "X25519"; readonly key: Uint8Array };

/** A private key with its public key. Zero `secret` when done with it. */
export interface PrivateKey {
  /** The matching public key, derived and checked when read. */
  readonly publicKey: PublicKey;
  /**
   * The private material in the form each provider takes: a PKCS#1 RSAPrivateKey DER for RSA
   * and RSA-PSS, the big-endian scalar padded to the curve size for EC (as the synchronous signature and
   * key agreement code takes it), and the 32-byte seed for Ed25519 and X25519.
   */
  readonly secret: Uint8Array;
}

/** Options for {@link readPrivate}. */
export interface ReadOptions {
  /** Password of an encrypted PKCS#8 key, as UTF-8, plain or wrapped in `Redacted`. Ignored for unencrypted keys. */
  readonly password?: string | Redacted<string>;
}

/** Options for {@link encryptPkcs8}. */
export interface EncryptOptions {
  /** PBKDF2-HMAC-SHA256 iterations, from 1,000 to 2,000,000. Defaults to 600,000. */
  readonly iterations?: number;
}

type Failure = Der.MalformedDer | CryptoError;
type Algorithm =
  | { readonly type: "RSA" }
  | { readonly type: "RSA-PSS"; readonly parameters?: PssParameters }
  | { readonly type: "EC"; readonly curve: Curve }
  | { readonly type: "Ed25519" }
  | { readonly type: "X25519" };

const curveOids: Record<Curve, string> = { "P-256": Oid.p256, "P-384": Oid.p384, "P-521": Oid.p521 };
const curves = new Map(Object.entries(curveOids).map(([curve, oid]) => [oid, curve as Curve]));
const scalarSizes: Record<Curve, number> = { "P-256": 32, "P-384": 48, "P-521": 66 };
const signers = { "P-256": "ECDSA-P256", "P-384": "ECDSA-P384", "P-521": "ECDSA-P521" } as const;
const MAX_RSA_BITS = 16384;

const unsupported = (operation: string, what: string) => fail(operation, "UnsupportedAlgorithm", "Unsupported " + what);
const mismatch = (operation: string) => fail(operation, "InvalidKey", "Public key does not match the private key");

/** Settle decoding failures as InvalidKey errors of `operation`. */
const settle = <T>(operation: string, result: Result<T, Failure>) => settleDer(operation, result, "InvalidKey");

const algorithmOf = Result.fn(function* (element: Der.Element, operation: string) {
  const [id, params] = yield* sequence(element, 1, 2);
  const oid = yield* Der.oid(id);
  switch (oid) {
    case Oid.rsaEncryption:
      if (params && params.tag !== 5) return malformed(params, "Unexpected rsaEncryption parameters");
      return Result.ok({ type: "RSA" } as const);
    case Oid.rsaPss:
      if (!params) return Result.ok({ type: "RSA-PSS" } as const);
      return Result.ok({ type: "RSA-PSS", parameters: yield* pssParameters(params, operation) } as const);
    case Oid.ecPublicKey: {
      if (params?.tag !== 6) return unsupported(operation, "EC parameters: only named curves are supported");
      const named = yield* Der.oid(params);
      const curve = curves.get(named);
      return curve ? Result.ok({ type: "EC", curve } as const) : unsupported(operation, "curve " + named);
    }
    case Oid.ed25519:
    case Oid.x25519:
      if (params) return malformed(params, "Unexpected key algorithm parameters");
      return Result.ok({ type: oid === Oid.ed25519 ? "Ed25519" : "X25519" } as const);
    default:
      return unsupported(operation, "key algorithm " + oid);
  }
});

const rsaSizes = /* @__PURE__ */ Result.fn(function* rsaSizes(element: Der.Element, modulus: Uint8Array, exponent: Uint8Array) {
  if (modulus.length * 8 > MAX_RSA_BITS) return yield* malformed(element, "RSA modulus is too large");
  if (exponent.length > modulus.length || !(exponent[exponent.length - 1] & 1) || toBigInt(exponent) < 3n)
    return yield* malformed(element, "Invalid RSA public exponent");
  return undefined;
});

const rsaPublic = Result.fn(function* (element: Der.Element) {
  const [n, e] = yield* sequence(element, 2);
  const modulus = yield* positive(n);
  const exponent = yield* positive(e);
  yield* rsaSizes(element, modulus, exponent);
  return Result.ok({ modulus: new Uint8Array(modulus), exponent: new Uint8Array(exponent) });
});

/** Read a two-prime RSAPrivateKey and check that its components belong together. */
const rsaPrivate = Result.fn(function* (element: Der.Element, operation: string) {
  const fields = yield* sequence(element, 9);
  if ((yield* Der.integer(fields[0])) !== 0n) return malformed(element, "Only two-prime RSA private keys are supported");
  const values: Uint8Array[] = [];
  for (let i = 1; i < 9; i++) values.push(yield* positive(fields[i]));
  const [modulus, exponent] = values;
  yield* rsaSizes(element, modulus, exponent);
  const [n, e, d, p, q, dp, dq, qi] = values.map(toBigInt);
  const consistent = p > 1n && q > 1n && n === p * q && d < n && dp === d % (p - 1n) && dq === d % (q - 1n) &&
    (e * dp) % (p - 1n) === 1n && (e * dq) % (q - 1n) === 1n && qi < p && (qi * q) % p === 1n;
  if (!consistent) return fail(operation, "InvalidKey", "Inconsistent RSA private key");
  return Result.ok({
    modulus: new Uint8Array(modulus), exponent: new Uint8Array(exponent), secret: new Uint8Array(element.raw),
  });
});

/** The public key an EC scalar, Ed25519 seed or X25519 seed derives. */
function derive(operation: string, algorithm: Algorithm, secret: Uint8Array): Result<PublicKey, CryptoError> {
  const invalid = (cause: CryptoError) =>
    new CryptoError({ operation, kind: "InvalidKey", cause, message: `${operation}: Invalid private key` });
  switch (algorithm.type) {
    case "EC":
      return Signature.publicKey(signers[algorithm.curve], secret).mapError(invalid)
        .map(point => ({ type: "EC", curve: algorithm.curve, point }));
    case "Ed25519":
      return Signature.publicKey("Ed25519", secret).mapError(invalid).map(key => ({ type: "Ed25519", key }));
    case "X25519":
      return KeyAgreement.publicKey("X25519", secret).mapError(invalid).map(key => ({ type: "X25519", key }));
    default:
      return fail(operation, "InvalidKey", "Not a curve key");
  }
}

/** Derive the public key and check any stored copy. Zeroes `secret` on failure. */
const curvePrivate = Result.fn(function* (operation: string, algorithm: Algorithm, secret: Uint8Array, stated?: Uint8Array) {
  const publicKey = derive(operation, algorithm, secret);
  if (!publicKey.ok) {
    secret.fill(0);
    return publicKey;
  }
  if (stated) {
    const encoded = algorithm.type === "EC" ? uncompressedPoint(operation, algorithm.curve, stated) : Result.ok(stated);
    if (!encoded.ok || !equals(encoded.value, publicBytes(publicKey.value))) {
      secret.fill(0);
      return mismatch(operation);
    }
  }
  return Result.ok<PrivateKey>({ publicKey: publicKey.value, secret });
});

const publicBytes = (key: PublicKey) =>
  key.type === "EC" ? key.point : key.type === "Ed25519" || key.type === "X25519" ? key.key : new Uint8Array();

/** Read an RFC 5915 ECPrivateKey. `curve` comes from the PKCS#8 algorithm when wrapped. */
const ecPrivate = Result.fn(function* (element: Der.Element, operation: string, curve?: Curve) {
  const [version, key, ...rest] = yield* sequence(element, 2, 4);
  if ((yield* Der.integer(version)) !== 1n) return malformed(version, "Expected ECPrivateKey version 1");
  const scalar = yield* Der.octets(key);
  let i = 0;
  if (rest[i]?.tag === 0xa0) {
    const params = yield* Der.explicit(rest[i++], 0);
    if (params.tag !== 6) return unsupported(operation, "EC parameters: only named curves are supported");
    const named = yield* Der.oid(params);
    const stated = curves.get(named);
    if (!stated) return unsupported(operation, "curve " + named);
    if (curve && curve !== stated) return malformed(params, "EC curve parameters disagree");
    curve = stated;
  }
  let point: Uint8Array | undefined;
  if (rest[i]?.tag === 0xa1) {
    const bits = yield* Der.explicit(rest[i++], 1).flatMap(Der.bitString);
    if (bits.unusedBits) return malformed(rest[i - 1], "Expected byte-aligned EC public key");
    point = bits.bytes;
  }
  if (i !== rest.length) return malformed(element, "Unexpected ECPrivateKey field");
  if (!curve) return malformed(element, "EC private key without a curve");
  const size = scalarSizes[curve];
  if (!scalar.length || scalar.length > size) return malformed(key, "Invalid EC private key length");
  const secret = new Uint8Array(size);
  secret.set(scalar, size - scalar.length);
  return curvePrivate(operation, { type: "EC", curve }, secret, point);
});

function withAlgorithm(algorithm: Algorithm, key: { modulus: Uint8Array; exponent: Uint8Array }): PublicKey {
  if (algorithm.type === "RSA") return { type: "RSA", ...key };
  return algorithm.type === "RSA-PSS" && algorithm.parameters
    ? { type: "RSA-PSS", ...key, parameters: algorithm.parameters }
    : { type: "RSA-PSS", ...key };
}

/** Read a SubjectPublicKeyInfo element. */
const spki = Result.fn(function* (root: Der.Element, operation: string) {
  const [identifier, bits] = yield* sequence(root, 2);
  const algorithm = yield* algorithmOf(identifier, operation);
  const { bytes, unusedBits } = yield* Der.bitString(bits);
  if (unusedBits) return malformed(bits, "Expected a byte-aligned public key");
  switch (algorithm.type) {
    case "RSA":
    case "RSA-PSS":
      return Result.ok(withAlgorithm(algorithm, yield* Der.parse(bytes).flatMap(rsaPublic)));
    case "EC": {
      const point = yield* uncompressedPoint(operation, algorithm.curve, bytes);
      return Result.ok({ type: "EC", curve: algorithm.curve, point } as const);
    }
    default:
      if (bytes.length !== 32) return malformed(bits, "Expected a 32-byte public key");
      return Result.ok({ type: algorithm.type, key: new Uint8Array(bytes) } as const);
  }
});

const pkcs8 = Result.fn(function* (root: Der.Element, operation: string) {
  const [version, identifier, key, ...rest] = yield* sequence(root, 3, 5);
  const v = yield* Der.integer(version);
  if (v !== 0n && v !== 1n) return malformed(version, "Unsupported PKCS#8 version");
  let i = 0, stated: Uint8Array | undefined;
  if (rest[i]?.tag === 0xa0) i++;
  if (rest[i]?.tag === 0x81) {
    const bits = rest[i++].content;
    if (v !== 1n || bits[0] !== 0) return malformed(rest[i - 1], "Invalid PKCS#8 public key");
    stated = bits.subarray(1);
  }
  if (i !== rest.length) return malformed(root, "Unexpected PKCS#8 field");
  const algorithm = yield* algorithmOf(identifier, operation);
  const inner = yield* Der.parse(yield* Der.octets(key));
  switch (algorithm.type) {
    case "RSA":
    case "RSA-PSS": {
      const { secret, ...components } = yield* rsaPrivate(inner, operation);
      const publicKey = withAlgorithm(algorithm, components);
      if (stated) {
        const given = Der.parse(stated).flatMap(rsaPublic);
        if (!given.ok || !matches(publicKey, { type: "RSA", ...given.value })) {
          secret.fill(0);
          return mismatch(operation);
        }
      }
      return Result.ok({ publicKey, secret });
    }
    case "EC":
      return ecPrivate(inner, operation, algorithm.curve);
    default: {
      const seed = yield* Der.octets(inner);
      if (seed.length !== 32) return malformed(inner, "Expected a 32-byte private key");
      return curvePrivate(operation, algorithm, new Uint8Array(seed), stated);
    }
  }
});

const encryptedPkcs8 = Result.fn(function* (root: Der.Element, password: string | undefined, operation: string, provider: Provider) {
  const [identifier, data] = yield* sequence(root, 2);
  const ciphertext = yield* Der.octets(data);
  if (password === undefined) return fail(operation, "InvalidArgument", "Encrypted key needs a password");
  const plain = yield* derivations(provider, password, operation).decrypt(identifier, ciphertext);
  try {
    // A wrong password usually fails the padding check. When it does not, the plaintext is noise.
    const key = Der.parse(plain).flatMap(inner => pkcs8(inner, operation));
    return key.ok || (key.error instanceof CryptoError && key.error.reason._tag !== "InvalidKey") ? key
      : fail(operation, "DecryptionFailed", "Wrong password or damaged key");
  } finally {
    plain.fill(0);
  }
});

const publicLabels = ["PUBLIC KEY", "RSA PUBLIC KEY"];
const privateLabels = ["PRIVATE KEY", "ENCRYPTED PRIVATE KEY", "RSA PRIVATE KEY", "EC PRIVATE KEY"];

/** Pick the one key block from PEM text, ignoring others such as `EC PARAMETERS`. */
const pemKey = /* @__PURE__ */ Result.fn(function* pemKey(operation: string, text: string, labels: string[]) {
  const blocks = yield* Pem.decodeAll(text)
    .mapError(cause => new CryptoError({ operation, kind: "InvalidKey", cause, message: `${operation}: ${cause.message}` }));
  const keys = blocks.filter(block => labels.includes(block.label));
  if (keys.length !== 1) return yield* fail(operation, "InvalidKey", `Expected one ${labels.join(" or ")} block`);
  return keys[0];
});

/**
 * Read a public key from a SubjectPublicKeyInfo or PKCS#1 RSAPublicKey, in DER or PEM.
 *
 * @param input - DER bytes, or PEM text with exactly one `PUBLIC KEY` or `RSA PUBLIC KEY` block.
 * @returns The public key, or a CryptoError with kind `InvalidKey` for malformed input or an
 *   EC point off its curve, and `UnsupportedAlgorithm` for other key types or explicit curves.
 * @example
 * ```ts
 * function algorithm(pem: string) {
 *   return Key.readPublic(pem).map(key => key.type);
 * }
 * ```
 * @category conversion
 */
export const readPublic: (input: Uint8Array | string) => Result<PublicKey, CryptoError> = /* @__PURE__ */ Result.fn(function* readPublic(input: Uint8Array | string) {
  return yield* settle("Key.readPublic", decodePublic(input));
});

const decodePublic = /* @__PURE__ */ Result.fn(function* (input: Uint8Array | string) {
  const operation = "Key.readPublic";
  let bytes = input as Uint8Array;
  if (typeof input === "string") bytes = (yield* pemKey(operation, input, publicLabels)).bytes;
  const root = yield* Der.parse(bytes);
  const [first] = yield* sequence(root, 2);
  if (first.tag === 0x30) return spki(root, operation);
  return rsaPublic(root).map((key): PublicKey => ({ type: "RSA", ...key }));
});

/**
 * Read a private key from PKCS#8, encrypted PKCS#8, PKCS#1 or SEC1, in DER or PEM.
 * The public key is derived and checked against any copy stored in the file.
 *
 * Encrypted PKCS#8 supports PBES2 (PBKDF2 with HMAC-SHA1 or HMAC-SHA256, and AES-CBC or 3DES)
 * and the PKCS#12 SHA-1 schemes. PBKDF2 is limited to 2,000,000 iterations.
 *
 * @param input - DER bytes, or PEM text with exactly one `PRIVATE KEY`, `ENCRYPTED PRIVATE KEY`,
 *   `RSA PRIVATE KEY` or `EC PRIVATE KEY` block. Other blocks, such as `EC PARAMETERS`, are ignored.
 * @returns The key, or a CryptoError: `InvalidKey` for malformed or inconsistent keys,
 *   `DecryptionFailed` for a wrong password, `InvalidArgument` when a password is missing, and
 *   `UnsupportedAlgorithm` for other key types or encryption schemes.
 * @example
 * ```ts
 * function unlock(pem: string, password: string) {
 *   return Key.readPrivate(pem, { password });
 * }
 * ```
 * @category conversion
 */
export function readPrivate(input: Uint8Array | string, options: ReadOptions = {}): Result<PrivateKey, CryptoError> {
  return readPrivateWith(input, options, portable);
}

/** Options for {@link readPrivateAsync}. */
export interface ReadAsyncOptions extends ReadOptions {
  /** Web Crypto provider for PBKDF2. Defaults to `globalThis.crypto`. */
  readonly provider?: Crypto;
}

/**
 * Read a private key as in {@link readPrivate}, using Web Crypto for PBKDF2. Unencrypted keys and the PKCS#12 SHA-1 schemes
 * behave as in `readPrivate`. The 2,000,000-iteration limit still applies.
 *
 * @returns The result of {@link readPrivate}, or a `CryptoError` with reason `ProviderUnavailable` if Web Crypto
 *   is missing, or `ProviderError` if PBKDF2 fails.
 * @example
 * ```ts
 * async function unlock(pem: string, password: string) {
 *   const result = await Key.readPrivateAsync(pem, { password });
 *   if (!result.ok) console.warn(result.error.reason._tag);
 *   return result;
 * }
 * ```
 * @category conversion
 */
export const readPrivateAsync: (input: Uint8Array | string, options?: ReadAsyncOptions) => AsyncResult<PrivateKey, CryptoError> =
  /* @__PURE__ */ Result.fn(async function* readPrivateAsync(input: Uint8Array | string, options: ReadAsyncOptions = {}) {
    return yield* withWebPbkdf2("Key.readPrivate", options.provider, provider => readPrivateWith(input, options, provider));
  });

/** {@link readPrivate} with the PBE `provider` that decrypts encrypted PKCS#8. Used by the async and runtime variants. @internal */
export function readPrivateWith(input: Uint8Array | string, options: ReadOptions, provider: Provider): Result<PrivateKey, CryptoError> {
  const operation = "Key.readPrivate";
  return settle(operation, Result.gen(function* () {
    let bytes = input as Uint8Array;
    if (typeof input === "string") bytes = (yield* pemKey(operation, input, privateLabels)).bytes;
    const root = yield* Der.parse(bytes);
    const [first, second, ...rest] = yield* sequence(root, 2, 9);
    if (first.tag === 0x30 && !rest.length) return encryptedPkcs8(root, unredact(options.password), operation, provider);
    if (rest.length === 7) {
      const key = yield* rsaPrivate(root, operation);
      return Result.ok<PrivateKey>({ publicKey: { type: "RSA", modulus: key.modulus, exponent: key.exponent }, secret: key.secret });
    }
    if (second.tag === 4) return ecPrivate(root, operation);
    return pkcs8(root, operation);
  }));
}

// OpenSSL writes NULL hash parameters, and RFC 4055 readers accept both forms.
const hashValue = (hash: Hash) => Asn1.sequence(Asn1.oid(hashOids[hash]), Asn1.null());

function algorithmValue(key: PublicKey): Asn1.Value {
  switch (key.type) {
    case "RSA": return Asn1.sequence(Asn1.oid(Oid.rsaEncryption), Asn1.null());
    case "RSA-PSS": {
      const params = key.parameters;
      if (!params) return Asn1.sequence(Asn1.oid(Oid.rsaPss));
      const fields: Asn1.Value[] = [];
      if (params.hash !== "SHA-1") fields.push(Asn1.explicit(0, hashValue(params.hash)));
      if (params.mgfHash !== "SHA-1")
        fields.push(Asn1.explicit(1, Asn1.sequence(Asn1.oid(Oid.mgf1), hashValue(params.mgfHash))));
      if (params.saltLength !== 20) fields.push(Asn1.explicit(2, Asn1.integer(params.saltLength)));
      return Asn1.sequence(Asn1.oid(Oid.rsaPss), Asn1.sequence(...fields));
    }
    case "EC": return Asn1.sequence(Asn1.oid(Oid.ecPublicKey), Asn1.oid(curveOids[key.curve]));
    default: return Asn1.sequence(Asn1.oid(key.type === "Ed25519" ? Oid.ed25519 : Oid.x25519));
  }
}

const rsaValue = (key: { modulus: Uint8Array; exponent: Uint8Array }) =>
  Asn1.sequence(Asn1.integer(key.modulus), Asn1.integer(key.exponent));

const encode = (operation: string, value: Asn1.Value) => Der.encode(value).mapError(cause =>
  new CryptoError({ operation, kind: "InvalidKey", cause, message: `${operation}: ${cause.message}` }));

const spkiValue: (operation: string, key: PublicKey) => Result<Uint8Array<ArrayBuffer>, CryptoError> = /* @__PURE__ */ Result.fn(function* spkiValue(operation: string, key: PublicKey) {
  if (!key || typeof key !== "object" || !["RSA", "RSA-PSS", "EC", "Ed25519", "X25519"].includes(key.type))
    return yield* fail(operation, "InvalidKey", "Unknown key type");
  const value: Result<Uint8Array, CryptoError> = key.type === "RSA" || key.type === "RSA-PSS"
    ? encode(operation, rsaValue(key)) : Result.ok(key.type === "EC" ? key.point : key.key);
  const bits = yield* value;
  return yield* encode(operation, Asn1.sequence(algorithmValue(key), Asn1.bitString(bits)));
});

/**
 * Write a public key as a DER SubjectPublicKeyInfo (`PUBLIC KEY` in PEM), the format Web Crypto,
 * OpenSSL and certificates use. The result is read back before it is returned, so an invalid key
 * is an error rather than a malformed file.
 *
 * @returns The DER bytes, or a CryptoError with kind `InvalidKey`.
 * @example
 * ```ts
 * function publicPem(key: Key.PublicKey) {
 *   return Key.toSpki(key).flatMap(der => Pem.encode("PUBLIC KEY", der));
 * }
 * ```
 * @category conversion
 */
export const toSpki: (key: PublicKey) => Result<Uint8Array<ArrayBuffer>, CryptoError> = /* @__PURE__ */ Result.fn(function* toSpki(key: PublicKey) {
  const operation = "Key.toSpki";
  const der = yield* spkiValue(operation, key);
  const read = settle(operation, Der.parse(der).flatMap(root => spki(root, operation)));
  if (!read.ok) return yield* read;
  return der;
});

const pkcs8Value: (operation: string, key: PrivateKey) => Result<Uint8Array<ArrayBuffer>, CryptoError> = /* @__PURE__ */ Result.fn(function* pkcs8Value(operation: string, key: PrivateKey) {
  if (!key?.publicKey || !(key.secret instanceof Uint8Array)) return yield* fail(operation, "InvalidKey", "Expected a private key");
  const { publicKey, secret } = key;
  const wrap = (inner: Uint8Array) => encode(operation,
    Asn1.sequence(Asn1.integer(0), algorithmValue(publicKey), Asn1.octetString(inner)));
  switch (publicKey.type) {
    case "RSA":
    case "RSA-PSS": return yield* wrap(secret);
    case "EC":
    case "Ed25519":
    case "X25519": {
      const inner = yield* encode(operation, publicKey.type === "EC"
        ? Asn1.sequence(Asn1.integer(1), Asn1.octetString(secret), Asn1.explicit(1, Asn1.bitString(publicKey.point)))
        : Asn1.octetString(secret));
      try {
        return yield* wrap(inner);
      } finally {
        inner.fill(0);
      }
    }
    default: return yield* fail(operation, "InvalidKey", "Unknown key type");
  }
});

/** Encode, then read back and check the result describes the same key. */
const writePkcs8 = /* @__PURE__ */ Result.fn(function* writePkcs8(operation: string, key: PrivateKey) {
  const der = yield* pkcs8Value(operation, key);
  const read = settle(operation, Der.parse(der).flatMap(root => pkcs8(root, operation)));
  if (!read.ok) {
    der.fill(0);
    return yield* read;
  }
  read.value.secret.fill(0);
  if (matches(read.value.publicKey, key.publicKey) && read.value.publicKey.type === key.publicKey.type) return der;
  der.fill(0);
  return yield* mismatch(operation);
});

/**
 * Write a private key as unencrypted DER PKCS#8 (`PRIVATE KEY` in PEM), which Web Crypto,
 * OpenSSL and Node import. EC keys include their public point. The secret and public key must
 * belong together. Zero the result when done.
 *
 * @returns The DER bytes, or a CryptoError with kind `InvalidKey`.
 * @example
 * ```ts
 * const pair = await Key.generate({ type: "EC", curve: "P-256" });
 * const der = pair.flatMap(Key.toPkcs8); // Unencrypted private key
 * ```
 * @category conversion
 */
export function toPkcs8(key: PrivateKey): Result<Uint8Array<ArrayBuffer>, CryptoError> {
  return writePkcs8("Key.toPkcs8", key);
}

/**
 * Write a private key as DER encrypted PKCS#8 (`ENCRYPTED PRIVATE KEY` in PEM), with PBES2:
 * PBKDF2-HMAC-SHA256, a random 16-byte salt and AES-256-CBC with a random IV. OpenSSL, Node and
 * Java read it. Key derivation runs in pure TypeScript, so the default 600,000 iterations take
 * about a second. {@link encryptPkcs8Async} (Web Crypto) and `NodeKey.encryptPkcs8`
 * (`@d4ario0/pki/Runtime/Node`) take about a tenth of that.
 *
 * @param password - Encoded as UTF-8.
 * @returns The DER bytes, or a CryptoError: `InvalidKey` for an invalid key, `InvalidArgument`
 *   for an out-of-range iteration count and `ProviderUnavailable` without secure randomness.
 * @example
 * ```ts
 * function protect(key: Key.PrivateKey, password: string) {
 *   return Key.encryptPkcs8(key, password).flatMap(der => Pem.encode("ENCRYPTED PRIVATE KEY", der));
 * }
 * ```
 * @category encryption
 */
export function encryptPkcs8(key: PrivateKey, password: string | Redacted<string>, options: EncryptOptions = {}): Result<Uint8Array<ArrayBuffer>, CryptoError> {
  return encryptWith(key, password, options, portable);
}

/** Options for {@link encryptPkcs8Async}. */
export interface EncryptAsyncOptions extends EncryptOptions {
  /** Web Crypto provider for PBKDF2. Defaults to `globalThis.crypto`. */
  readonly provider?: Crypto;
}

/**
 * Encrypt a key as in {@link encryptPkcs8}, using Web Crypto for PBKDF2.
 *
 * @returns The result of {@link encryptPkcs8}, or a `CryptoError` with reason `ProviderUnavailable` if Web Crypto
 *   is missing, or `ProviderError` if PBKDF2 fails.
 * @example
 * ```ts
 * function protect(key: Key.PrivateKey, password: string) {
 *   return Key.encryptPkcs8Async(key, password, { iterations: 600_000 });
 * }
 * ```
 * @category encryption
 */
export const encryptPkcs8Async: (key: PrivateKey, password: string | Redacted<string>, options?: EncryptAsyncOptions) => AsyncResult<Uint8Array<ArrayBuffer>, CryptoError> =
  /* @__PURE__ */ Result.fn(async function* encryptPkcs8Async(key: PrivateKey, password: string | Redacted<string>, options: EncryptAsyncOptions = {}) {
    return yield* withWebPbkdf2("Key.encryptPkcs8", options.provider, provider => encryptWith(key, password, options, provider));
  });

/** {@link encryptPkcs8} with the PBE `provider` that derives the key. Used by the async and runtime variants. @internal */
export const encryptWith: (key: PrivateKey, secret: string | Redacted<string>, options: EncryptOptions, provider: Provider) => Result<Uint8Array<ArrayBuffer>, CryptoError> = /* @__PURE__ */ Result.fn(function* encryptWith(key: PrivateKey, secret: string | Redacted<string>, options: EncryptOptions, provider: Provider) {
  const operation = "Key.encryptPkcs8";
  const password = unredact(secret);
  const iterations = options.iterations ?? 600_000;
  if (typeof password !== "string") return yield* fail(operation, "InvalidArgument", "Expected a password string");
  if (!Num.isSafeInteger(iterations) || !Num.isBetween(iterations, { min: 1000, max: 2_000_000 }))
    return yield* fail(operation, "InvalidArgument", "Iterations must be between 1,000 and 2,000,000");
  const plain = yield* writePkcs8(operation, key);
  const encrypted = pbes2Encrypt(operation, password, plain, iterations, provider);
  plain.fill(0);
  const { algorithm, ciphertext } = yield* encrypted;
  return yield* encode(operation, Asn1.sequence(algorithm, Asn1.octetString(ciphertext)));
});

/**
 * Compare two public keys, independent of the container they were read from. RSA and RSA-PSS
 * keys match when the modulus and exponent agree, since they are the same key pair. Not
 * constant time: it is meant for public values.
 *
 * @returns `true` when both describe the same key.
 * @example
 * ```ts
 * function matches(pem: string, key: Key.PrivateKey) {
 *   return Key.readPublic(pem).map(pub => Key.matches(pub, key.publicKey));
 * }
 * ```
 * @category inspection
 */
export function matches(a: PublicKey, b: PublicKey): boolean {
  if ((a.type === "RSA" || a.type === "RSA-PSS") && (b.type === "RSA" || b.type === "RSA-PSS"))
    return equals(a.modulus, b.modulus) && equals(a.exponent, b.exponent);
  if (a.type === "EC" && b.type === "EC") return a.curve === b.curve && equals(a.point, b.point);
  if (a.type === "Ed25519" && b.type === "Ed25519" || a.type === "X25519" && b.type === "X25519")
    return equals(a.key, b.key);
  return false;
}

/** Which key {@link generate} makes. */
export type GenerateOptions =
  /** RSA with exponent 65537. `bits` is 2048, 3072 (default) or 4096. */
  | { readonly type: "RSA"; readonly bits?: 2048 | 3072 | 4096; readonly provider?: Crypto }
  | { readonly type: "EC"; readonly curve: Curve }
  | { readonly type: "Ed25519" }
  | { readonly type: "X25519" };

/**
 * Generate a key pair from secure randomness. EC, Ed25519 and X25519 keys are made in pure
 * TypeScript. RSA keys come from Web Crypto, which is why the result is asynchronous. To make
 * an RSA-PSS key, generate an RSA key and set `publicKey.type` to `"RSA-PSS"`.
 *
 * @returns The private key. Fails with `InvalidArgument` for unknown options and
 *   `ProviderUnavailable` without secure randomness or Web Crypto.
 * @example
 * ```ts
 * const pair = await Key.generate({ type: "EC", curve: "P-256" });
 * if (pair.ok) console.log(pair.value.publicKey.type); // "EC"
 * ```
 * @category construction
 */
export const generate: (options: GenerateOptions) => AsyncResult<PrivateKey, CryptoError> = /* @__PURE__ */ Result.fn(async function* generate(options: GenerateOptions) {
  const operation = "Key.generate";
  switch (options?.type) {
    case "RSA": {
      const bits = options.bits ?? 3072;
      if (![2048, 3072, 4096].includes(bits)) return fail(operation, "InvalidArgument", "RSA keys are 2048, 3072 or 4096 bits");
      const web = yield* WebCrypto.get(options.provider, operation);
      const pair = yield* native(operation, () => web.subtle.generateKey({
        name: "RSASSA-PKCS1-v1_5", modulusLength: bits, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256",
      }, true, ["sign", "verify"]));
      const der = new Uint8Array(yield* native(operation, () => web.subtle.exportKey("pkcs8", pair.privateKey)));
      try {
        return settle(operation, Der.parse(der).flatMap(root => pkcs8(root, operation)));
      } finally {
        der.fill(0);
      }
    }
    case "EC":
    case "Ed25519":
    case "X25519": {
      if (options.type === "EC" && !Object.hasOwn(signers, options.curve))
        return fail(operation, "InvalidArgument", "Unknown curve");
      const pair = yield* options.type === "X25519" ? KeyAgreement.generateKey("X25519")
        : Signature.generateKey(options.type === "EC" ? signers[options.curve] : "Ed25519");
      const algorithm: Algorithm = options.type === "EC" ? { type: "EC", curve: options.curve } : { type: options.type };
      return curvePrivate(operation, algorithm, pair.privateKey, pair.publicKey);
    }
    default:
      return fail(operation, "InvalidArgument", "Unknown key type");
  }
});
