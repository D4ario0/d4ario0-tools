import * as Utf8 from "@d4ario0/stdx/Encoding/Utf8";
import * as Hex from "@d4ario0/stdx/Encoding/Hex";
import { Result, type AsyncResult } from "@d4ario0/stdx/Result";
import { CryptoError } from "@d4ario0/stdx/Crypto/CryptoError";
import { fail } from "../_internal/crypto.ts";
import * as Asn1 from "../Asn1.ts";
import * as Der from "../Der.ts";
import { rc2Cbc, tripleDesCbc } from "./cipher.ts";
import { deriveWith } from "./kdf.ts";
import { aesCbc, pbkdf2, randomBytes, sha1, sha256 } from "./primitives.ts";
import { sequence } from "./asn1.ts";
import { Oid } from "./oid.ts";

type Decrypt = (key: Uint8Array, iv: Uint8Array, data: Uint8Array) => Result<Uint8Array, CryptoError>;
export interface Provider {
  aes: Decrypt;
  tripleDes?: Decrypt;
  pbkdf2: (hash: "SHA-1" | "SHA-256", password: Uint8Array,
    options: { salt: Uint8Array; iterations: number; length: number }) => Result<Uint8Array, CryptoError>;
  /** The RFC 7292 KDF. Defaults to the TypeScript implementation. */
  deriveKey?: typeof deriveWith;
  /** Secure random bytes. Defaults to `SecureRandom`. */
  random?: (size: number) => Result<Uint8Array, CryptoError>;
}

export const invalid = (detail: string, operation = "Pkcs12.parse") => fail(operation, "InvalidArgument", detail);
export const unsupported = (oid: string, operation = "Pkcs12.parse") =>
  fail(operation, "UnsupportedAlgorithm", "Unsupported algorithm " + oid);

// Bound both individual counts and the aggregate work for files with many encrypted bags.
export function roundBudget(operation = "Pkcs12.parse") {
  let remaining = 8_000_000;
  return function rounds(field: Der.Element | undefined, blocks: number) {
    if (!field) return Result.ok(1);
    if (field.content.length > 4) return invalid("Iteration count out of range", operation);
    return Der.integer(field).flatMap(n => {
      if (n < 1n || n > 2_000_000n) return invalid("Iteration count out of range", operation);
      remaining -= Number(n) * blocks;
      return remaining < 0 ? invalid("PKCS#12 derivation budget exceeded", operation) : Result.ok(Number(n));
    });
  };
}

export function derivations(provider: Provider, password: string | null, operation = "Pkcs12.parse") {
  const rounds = roundBudget(operation);
  const tripleDes: Decrypt = provider.tripleDes ?? ((key, iv, data) =>
    tripleDesCbc(key, iv).flatMap(box => box.decrypt(data)));
  const rc2: Decrypt = (key, iv, data) => rc2Cbc(key, iv).flatMap(box => box.decrypt(data));
  // Bad padding after a successful key derivation means a wrong key or damaged ciphertext.
  const opened = (result: Result<Uint8Array, CryptoError>) => result.mapError(cause => new CryptoError({
    operation, kind: "DecryptionFailed", cause, message: `${operation}: Decryption failed`,
  }));

  function legacy(params: Der.Element, data: Uint8Array, length: number, decrypt: Decrypt) {
    return Result.gen(function* () {
      const [s, count] = yield* sequence(params, 2);
      const salt = yield* Der.octets(s);
      const iterations = yield* rounds(count, Math.ceil(length / sha1.outputLen) + 1);
      const kdf = provider.deriveKey ?? deriveWith;
      const key = yield* kdf(sha1, password, { salt, iterations, purpose: "key", length });
      const iv = kdf(sha1, password, { salt, iterations, purpose: "iv", length: 8 });
      if (!iv.ok) {
        key.fill(0);
        return iv;
      }
      try {
        return opened(decrypt(key, iv.value, data));
      } finally {
        key.fill(0);
        iv.value.fill(0);
      }
    });
  }

  function decrypt(identifier: Der.Element, data: Uint8Array) {
    return Result.gen(function* () {
      const [id, params] = yield* sequence(identifier, 2);
      const oid = yield* Der.oid(id);
      switch (oid) {
        case Oid.pbeSha1TripleDes: return legacy(params, data, 24, tripleDes);
        case Oid.pbeSha1TwoKeyTripleDes: return legacy(params, data, 16, tripleDes);
        case Oid.pbeSha1Rc2_128: return legacy(params, data, 16, rc2);
        case Oid.pbeSha1Rc2_40: return legacy(params, data, 5, rc2);
        case Oid.pbes2: break;
        default: return unsupported(oid, operation);
      }

      const [kdf, cipher] = yield* sequence(params, 2);
      const [kdfId, options] = yield* sequence(kdf, 2);
      const kdfOid = yield* Der.oid(kdfId);
      if (kdfOid !== Oid.pbkdf2) return unsupported(kdfOid, operation);
      const [cipherId, vector] = yield* sequence(cipher, 2);
      const cipherOid = yield* Der.oid(cipherId);
      const triple = cipherOid === Oid.tripleDesCbc;
      const length = cipherOid === Oid.aes128Cbc ? 16 : cipherOid === Oid.aes192Cbc || triple ? 24
        : cipherOid === Oid.aes256Cbc ? 32 : 0;
      const open = triple ? tripleDes : provider.aes;
      if (!length) return unsupported(cipherOid, operation);
      const iv = yield* Der.octets(vector);
      if (iv.length !== (triple ? 8 : 16)) return invalid("Invalid CBC IV", operation);
      const [s, count, ...rest] = yield* sequence(options, 2, 4);
      const salt = yield* Der.octets(s);
      if (salt.length > 65536) return invalid("PBKDF2 salt too large", operation);
      if (rest[0]?.tag === 2) {
        const size = yield* Der.integer(rest.shift()!);
        if (size !== BigInt(length)) return invalid("Inconsistent PBKDF2 key length", operation);
      }
      if (rest.length > 1) return invalid("Unexpected PBKDF2 fields", operation);
      let prf: string = Oid.hmacSha1;
      if (rest.length) {
        const [type, param] = yield* sequence(rest[0], 1, 2);
        if (param && param.tag !== 5) return invalid("Invalid PRF parameters", operation);
        prf = yield* Der.oid(type);
      }
      const hash = prf === Oid.hmacSha1 ? sha1 : prf === Oid.hmacSha256 ? sha256 : undefined;
      if (!hash) return unsupported(prf, operation);
      const iterations = yield* rounds(count, Math.ceil(length / hash.outputLen));
      const pass = Utf8.encode(password ?? "");
      const derived = provider.pbkdf2(hash === sha1 ? "SHA-1" : "SHA-256", pass, { salt, iterations, length });
      pass.fill(0);
      if (!derived.ok) return derived;
      try {
        return opened(open(derived.value, iv, data));
      } finally {
        derived.value.fill(0);
      }
    });
  }
  return { rounds, decrypt };
}

/** Pure TypeScript AES and PBKDF2, used by the portable readers. */
export const portable: Provider = {
  aes: (key, iv, data) => aesCbc(key, iv).flatMap(cipher => cipher.decrypt(data)),
  pbkdf2: (hash, password, options) => pbkdf2(hash === "SHA-1" ? sha1 : sha256, password, options),
};

/** Random bytes from the provider, as a CryptoError of `operation`. */
export function random(operation: string, provider: Provider, size: number): Result<Uint8Array, CryptoError> {
  if (provider.random) return provider.random(size);
  return randomBytes(size).mapError(cause =>
    cause instanceof CryptoError ? cause : new CryptoError({ operation, cause, message: `${operation}: ${cause.message}` }));
}

/**
 * Encrypt with PBES2: PBKDF2-HMAC-SHA256, a random 16-byte salt and AES-256-CBC with a random IV.
 * Returns the AlgorithmIdentifier and ciphertext. The caller checks the iteration count.
 */
export const pbes2Encrypt = /* @__PURE__ */ Result.fn(function* pbes2Encrypt(operation: string, password: string, plain: Uint8Array, iterations: number, provider: Provider = portable) {
  const salt = yield* random(operation, provider, 16);
  const iv = yield* random(operation, provider, 16);
  const pass = Utf8.encode(password);
  const derived = provider.pbkdf2("SHA-256", pass, { salt, iterations, length: 32 });
  pass.fill(0);
  const encrypted = derived.flatMap(secret => aesCbc(secret, iv).flatMap(cipher => cipher.encrypt(plain)));
  if (derived.ok) derived.value.fill(0);
  const ciphertext = yield* encrypted;
  const algorithm = Asn1.sequence(Asn1.oid(Oid.pbes2), Asn1.sequence(
    Asn1.sequence(Asn1.oid(Oid.pbkdf2), Asn1.sequence(
      Asn1.octetString(salt), Asn1.integer(iterations), Asn1.sequence(Asn1.oid(Oid.hmacSha256), Asn1.null()))),
    Asn1.sequence(Asn1.oid(Oid.aes256Cbc), Asn1.octetString(iv))));
  return Result.ok({ algorithm, ciphertext });
});

const pending = new CryptoError({ operation: "pbkdf2", kind: "ProviderError", message: "Derivation pending" });
type Pbkdf2Request = { id: string; hash: "SHA-1" | "SHA-256"; password: Uint8Array<ArrayBuffer>; salt: Uint8Array<ArrayBuffer>; iterations: number; length: number };

/**
 * Run a synchronous PBE reader or writer with PBKDF2 on Web Crypto. Each run stops at the first
 * derivation it does not have yet; that derivation is computed natively, then the run repeats.
 * RFC 7292 derivations run in WebAssembly (TypeScript where unavailable) and are computed once. Iteration limits still apply,
 * because the reader checks them before asking. Derived keys are zeroed afterwards.
 */
export function withWebPbkdf2<T>(
  operation: string, crypto: Crypto | undefined, run: (provider: Provider) => Result<T, CryptoError>,
): AsyncResult<T, CryptoError> {
  // fromAsync cannot resolve ExtractValue<Result<T, E>> to T while T is generic.
  return Result.fromAsync(webPbkdf2(operation, crypto, run)) as AsyncResult<T, CryptoError>;
}

async function webPbkdf2<T>(
  operation: string, crypto: Crypto | undefined, run: (provider: Provider) => Result<T, CryptoError>,
): Promise<Result<T, CryptoError>> {
  const subtle = (crypto ?? globalThis.crypto)?.subtle;
  if (!subtle) return fail(operation, "ProviderUnavailable", "Web Crypto is not available");
  const derived = new Map<string, Uint8Array>(), kdf = new Map<string, Result<Uint8Array, CryptoError>>();
  let missing: Pbkdf2Request | undefined;
  // Writers draw salts and IVs; repeat the same bytes in every round so derivations stay valid.
  const draws: Uint8Array[] = [];
  let drawn = 0;
  const provider: Provider = {
    ...portable,
    pbkdf2(hash, password, options) {
      // One call uses one password, so it is not part of the key.
      const id = [hash, Hex.encode(options.salt), options.iterations, options.length].join(":");
      const known = derived.get(id);
      if (known) return Result.ok(new Uint8Array(known));
      missing = { id, hash, password: new Uint8Array(password), salt: new Uint8Array(options.salt), iterations: options.iterations, length: options.length };
      return Result.error(pending);
    },
    deriveKey(hash, password, options) {
      const id = [hash === sha1 ? 1 : 256, Hex.encode(options.salt), options.iterations, options.purpose, options.length].join(":");
      let result = kdf.get(id);
      if (!result) kdf.set(id, result = deriveWith(hash, password, options));
      return result.map(bytes => new Uint8Array(bytes));
    },
    random(size) {
      const known = draws[drawn];
      if (known && known.length === size) {
        drawn++;
        return Result.ok(new Uint8Array(known));
      }
      return random(operation, portable, size).map(bytes => {
        draws[drawn++] = new Uint8Array(bytes);
        return bytes;
      });
    },
  };
  try {
    // Each round adds one derivation; a PFX rarely needs more than three.
    for (let round = 0; round < 16; round++) {
      missing = undefined;
      drawn = 0;
      const result = run(provider);
      if (!missing) return result;
      const request: Pbkdf2Request = missing;
      const bits = await Result.try(async () => {
        const key = await subtle.importKey("raw", request.password, "PBKDF2", false, ["deriveBits"]);
        return new Uint8Array(await subtle.deriveBits({
          name: "PBKDF2", hash: request.hash, salt: request.salt, iterations: request.iterations,
        }, key, request.length * 8));
      }, cause => new CryptoError({ operation, kind: "ProviderError", cause, message: `${operation}: Web Crypto PBKDF2 failed` }));
      request.password.fill(0);
      if (!bits.ok) return bits;
      derived.set(request.id, bits.value);
    }
    return fail(operation, "InvalidArgument", "Too many password derivations");
  } finally {
    for (const value of derived.values()) value.fill(0);
    for (const value of kdf.values()) if (value.ok) value.value.fill(0);
  }
}
