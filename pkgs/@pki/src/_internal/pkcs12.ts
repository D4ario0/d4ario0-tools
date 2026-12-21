/** Shared, password-integrity PFX reader and writer. @internal */
import * as Utf16 from "@d4ario0/stdx/Encoding/Utf16";
import { Result } from "@d4ario0/stdx/Result";
import type { Redacted } from "@d4ario0/stdx/Logging/Redacted";
import { CryptoError, fail, unredact } from "../_internal/crypto.ts";
import * as Der from "../Der.ts";
import { deriveWith } from "./kdf.ts";
import { sha1, sha256, verify } from "./primitives.ts";
import { sequence } from "./asn1.ts";
import { Oid } from "./oid.ts";
import { derivations, invalid, pbes2Encrypt, random, roundBudget, unsupported, type Provider } from "./pbe.ts";
import * as Num from "@d4ario0/stdx/Num";
import * as Asn1 from "../Asn1.ts";
import * as Key from "../Key.ts";
import * as X509 from "../X509.ts";
import type { CreateOptions } from "../Pkcs12.ts";
import { settle } from "./build.ts";
import { hmac } from "./primitives.ts";

/** One key or certificate bag from a PFX, with its attributes. */
export interface Bag {
  /** Unencrypted PKCS#8 private key or DER X.509 certificate. */
  readonly value: Uint8Array;
  /** The friendlyName attribute, a label shown by keychains. */
  readonly friendlyName?: string;
  /** The localKeyId attribute, which pairs a key with its certificate. */
  readonly localKeyId?: Uint8Array;
}

/** Every key and certificate bag in a PFX, in file order. Nothing in it is trusted. */
export interface Contents {
  /** Private key bags, decrypted. */
  readonly keys: readonly Bag[];
  /** Certificate bags. */
  readonly certificates: readonly Bag[];
}

const embedded = (data: Uint8Array) => Der.parse(data, { encoding: "ber" });

const contentInfo = Result.fn(function* (element: Der.Element) {
  const [type, wrapper] = yield* sequence(element, 2);
  const oid = yield* Der.oid(type);
  const content = yield* Der.explicit(wrapper, 0);
  return Result.ok({ oid, content });
});

const attributes = Result.fn(function* (set?: Der.Element) {
  const info: { friendlyName?: string; localKeyId?: Uint8Array } = {};
  if (!set) return Result.ok(info);
  if (set.tag !== 0x31) return invalid("Expected bag attributes");
  const list = yield* Der.children(set);
  for (const attribute of list) {
    const [id, values] = yield* sequence(attribute, 2);
    const oid = yield* Der.oid(id);
    if (values.tag !== 0x31) return invalid("Expected attribute values");
    if (oid !== Oid.friendlyName && oid !== Oid.localKeyId) continue;
    const entries = yield* Der.children(values);
    if (entries.length !== 1) return invalid("Expected one attribute value");
    const [value] = entries;
    if (oid === Oid.localKeyId) {
      if (info.localKeyId) return invalid("Duplicate localKeyId");
      info.localKeyId = new Uint8Array(yield* Der.octets(value));
    } else {
      if (value.tag !== 30 || info.friendlyName !== undefined) return invalid("Invalid friendlyName");
      info.friendlyName = yield* Utf16.decode(value.content, { endian: "be", keepBom: true })
        .mapError(() => new Der.MalformedDer({ offset: value.offset, message: "Malformed BMPString" }));
    }
  }
  return Result.ok(info);
});

// CMS encryptedContent is [0] IMPLICIT OCTET STRING, possibly chunked in BER.
const encryptedBytes = /* @__PURE__ */ Result.fn(function* encryptedBytes(element: Der.Element) {
  if (element.tag === 0x80) return element.content;
  if (element.tag !== 0xa0) return yield* invalid("Expected encrypted content");
  const encoded = new Uint8Array(element.raw);
  encoded[0] = 0x24;
  return yield* embedded(encoded).flatMap(Der.octets);
});

// Native readers can accept a PFX without integrity protection. Require the
// same authenticated envelope and MAC work limit before either implementation.
const envelope = Result.fn(function* (bytes: Uint8Array, rounds: ReturnType<typeof roundBudget>) {
  const pfx = yield* embedded(bytes);
  const [version, auth, mac] = yield* sequence(pfx, 3);
  if ((yield* Der.integer(version)) !== 3n) return invalid("Expected PFX version 3");
  const safe = yield* contentInfo(auth);
  if (safe.oid !== Oid.data) return unsupported(safe.oid);
  const data = yield* Der.octets(safe.content);
  const [digest, s, count] = yield* sequence(mac, 2, 3);
  const [identifier, expected] = yield* sequence(digest, 2);
  const [id, params] = yield* sequence(identifier, 1, 2);
  const oid = yield* Der.oid(id);
  const hash = oid === Oid.sha1 ? sha1 : oid === Oid.sha256 ? sha256 : undefined;
  if (!hash) return unsupported(oid);
  if (params && params.tag !== 5) return invalid("Invalid MAC digest parameters");
  const salt = yield* Der.octets(s);
  const tag = yield* Der.octets(expected);
  const iterations = yield* rounds(count, 1);
  if (salt.length > 65536) return invalid("MAC salt too large");
  if (tag.length !== hash.outputLen) return invalid("Invalid MAC length");
  return Result.ok({ hash, salt, iterations, data, tag });
});

function parseError(error: CryptoError | Der.MalformedDer) {
  return error instanceof CryptoError ? error : new CryptoError({
    operation: "Pkcs12.parse", kind: "InvalidArgument", cause: error, message: error.message,
  });
}

function inputTooLarge(bytes: Uint8Array, password: string | null) {
  return bytes.length > 16 * 1024 * 1024 || (password?.length ?? 0) > 65536;
}

export const checkEnvelope = /* @__PURE__ */ Result.fn(function* checkEnvelope(bytes: Uint8Array, password: string) {
  if (inputTooLarge(bytes, password)) return yield* invalid("PKCS#12 input too large");
  return yield* envelope(bytes, roundBudget()).map(() => undefined).mapError(parseError);
});

export function reader(provider: Provider) {
  return function parse(bytes: Uint8Array, secret: string | Redacted<string> | null): Result<Contents, CryptoError> {
    const password = unredact(secret);
    if (inputTooLarge(bytes, password))
      return invalid("PKCS#12 input too large");
    const { rounds, decrypt } = derivations(provider, password);
    const keys: Bag[] = [];
    const certificates: Bag[] = [];

    function bags(root: Der.Element, depth: number): Result<void, CryptoError | Der.MalformedDer> {
      return Result.gen(function* () {
        if (depth > 4) return invalid("SafeContents nesting exceeds four levels");
        const entries = yield* sequence(root, 0, Infinity);
        for (const entry of entries) {
          const [type, wrapper, attrs] = yield* sequence(entry, 2, 3);
          const oid = yield* Der.oid(type);
          const value = yield* Der.explicit(wrapper, 0);
          const info = yield* attributes(attrs);
          switch (oid) {
            case Oid.keyBag:
              if (value.tag !== 0x30) return invalid("Expected PrivateKeyInfo");
              keys.push({ ...info, value: new Uint8Array(value.raw) });
              break;
            case Oid.shroudedKeyBag: {
              const [algorithm, ciphertext] = yield* sequence(value, 2);
              const data = yield* Der.octets(ciphertext);
              const key = yield* decrypt(algorithm, data);
              keys.push({ ...info, value: key });
              break;
            }
            case Oid.certBag: {
              const cert = yield* contentInfo(value);
              if (cert.oid !== Oid.x509Certificate) return unsupported(cert.oid);
              const der = yield* Der.octets(cert.content);
              certificates.push({ ...info, value: new Uint8Array(der) });
              break;
            }
            case Oid.safeContentsBag:
              yield* bags(value, depth + 1);
              break;
          }
        }
        return Result.ok(undefined);
      });
    }

    const result = Result.gen(function* () {
      const { hash, salt, iterations, data, tag } = yield* envelope(bytes, rounds);
      const key = yield* (provider.deriveKey ?? deriveWith)(hash, password, { salt, iterations, purpose: "mac", length: hash.outputLen });
      const valid = verify(hash, key, data, tag);
      key.fill(0);
      if (!valid) return fail("Pkcs12.parse", "IntegrityFailed", "Incorrect password or damaged PKCS#12 file");

      // Do not parse or decrypt any bag until authenticating the original bytes.
      const list = yield* embedded(data);
      const entries = yield* sequence(list, 0, Infinity);
      for (const entry of entries) {
        const { oid, content } = yield* contentInfo(entry);
        if (oid === Oid.data) {
          const plain = yield* Der.octets(content);
          const root = yield* embedded(plain);
          yield* bags(root, 0);
        } else if (oid === Oid.encryptedData) {
          const [version, encrypted] = yield* sequence(content, 2);
          if ((yield* Der.integer(version)) !== 0n) return invalid("Unexpected EncryptedData version");
          const [type, algorithm, ciphertext] = yield* sequence(encrypted, 3);
          if ((yield* Der.oid(type)) !== Oid.data) return invalid("Expected encrypted data");
          const encoded = yield* encryptedBytes(ciphertext);
          const plain = yield* decrypt(algorithm, encoded);
          const decoded = embedded(plain).flatMap(root => bags(root, 0));
          plain.fill(0);
          if (!decoded.ok) return decoded;
        } else return unsupported(oid);
      }
      return Result.ok({ keys, certificates });
    });
    if (!result.ok) for (const bag of keys) bag.value.fill(0);
    return result.mapError(parseError);
  };
}

export { identityReader, selectIdentity, type Identity } from "./identity.ts";

/** `Pkcs12.create` with the PBE `provider` that derives keys and draws salts. Used by the async and runtime variants. @internal */
export const createWith: (options: CreateOptions, secret: string | Redacted<string>, provider: Provider) => Result<Uint8Array<ArrayBuffer>, CryptoError> = /* @__PURE__ */ Result.fn(function* createWith(options: CreateOptions, secret: string | Redacted<string>, provider: Provider) {
  const password = unredact(secret);
  const operation = "Pkcs12.create";
  const iterations = options?.iterations ?? 600_000;
  if (typeof password !== "string" || password.length > 65536) return yield* fail(operation, "InvalidArgument", "Expected a password string");
  if (!Num.isSafeInteger(iterations) || !Num.isBetween(iterations, { min: 1000, max: 2_000_000 }))
    return yield* fail(operation, "InvalidArgument", "Iterations must be between 1,000 and 2,000,000");
  const { key, certificates, friendlyName } = options;
  if (!Array.isArray(certificates) || certificates.length > 64 || (!certificates.length && !key))
    return yield* fail(operation, "InvalidArgument", "Expected up to 64 certificates");
  if (friendlyName !== undefined && (typeof friendlyName !== "string" || !friendlyName))
    return yield* fail(operation, "InvalidArgument", "Invalid friendly name");
  for (const der of certificates)
    if (!(der instanceof Uint8Array) || !X509.parse(der).ok) return yield* fail(operation, "InvalidArgument", "Invalid certificate");
  const attributes = (localKeyId?: Uint8Array) => {
    const list: Asn1.Value[] = [];
    if (friendlyName !== undefined) list.push(Asn1.sequence(Asn1.oid(Oid.friendlyName), Asn1.set(Asn1.bmpString(friendlyName))));
    if (localKeyId) list.push(Asn1.sequence(Asn1.oid(Oid.localKeyId), Asn1.set(Asn1.octetString(localKeyId))));
    return list.length ? [Asn1.set(...list)] : [];
  };
  let id: Uint8Array | undefined;
  if (key) {
    const leaf = certificates.length ? X509.parse(certificates[0]).getOrNull() : null;
    if (!leaf?.publicKey || !Key.matches(leaf.publicKey, key.publicKey))
      return yield* fail(operation, "InvalidKey", "The key does not match the first certificate");
    id = sha1(certificates[0]);
  }
  const certBags = certificates.map((der, i) => Asn1.sequence(Asn1.oid(Oid.certBag),
    Asn1.explicit(0, Asn1.sequence(Asn1.oid(Oid.x509Certificate), Asn1.explicit(0, Asn1.octetString(der)))),
    ...(i === 0 && id ? attributes(id) : [])));
  const safe: Asn1.Value[] = [];
  if (certBags.length) {
    const plain = yield* settle(operation, Der.encode(Asn1.sequence(...certBags)));
    if (options.encryptCertificates === false) {
      safe.push(Asn1.sequence(Asn1.oid(Oid.data), Asn1.explicit(0, Asn1.octetString(plain))));
    } else {
      const { algorithm, ciphertext } = yield* pbes2Encrypt(operation, password, plain, iterations, provider);
      safe.push(Asn1.sequence(Asn1.oid(Oid.encryptedData), Asn1.explicit(0, Asn1.sequence(Asn1.integer(0),
        Asn1.sequence(Asn1.oid(Oid.data), algorithm, Asn1.implicit(0, Asn1.octetString(ciphertext)))))));
    }
  }
  if (key) {
    const pkcs8 = yield* Key.toPkcs8(key);
    const encrypted = pbes2Encrypt(operation, password, pkcs8, iterations, provider);
    pkcs8.fill(0);
    const { algorithm, ciphertext } = yield* encrypted;
    const shrouded = yield* settle(operation, Der.encode(Asn1.sequence(algorithm, Asn1.octetString(ciphertext))));
    const bags = yield* settle(operation, Der.encode(Asn1.sequence(Asn1.sequence(Asn1.oid(Oid.shroudedKeyBag),
      Asn1.explicit(0, Asn1.raw(shrouded)), ...attributes(id)))));
    safe.push(Asn1.sequence(Asn1.oid(Oid.data), Asn1.explicit(0, Asn1.octetString(bags))));
  }
  const data = yield* settle(operation, Der.encode(Asn1.sequence(...safe)));
  const salt = yield* random(operation, provider, 16);
  const macKey = yield* (provider.deriveKey ?? deriveWith)(sha256, password, { salt, iterations, purpose: "mac", length: 32 });
  const tag = hmac(sha256, macKey, data);
  macKey.fill(0);
  return yield* settle(operation, Der.encode(Asn1.sequence(Asn1.integer(3),
    Asn1.sequence(Asn1.oid(Oid.data), Asn1.explicit(0, Asn1.octetString(data))),
    Asn1.sequence(Asn1.sequence(Asn1.sequence(Asn1.oid(Oid.sha256), Asn1.null()), Asn1.octetString(tag)),
      Asn1.octetString(salt), Asn1.integer(iterations)))));
});
