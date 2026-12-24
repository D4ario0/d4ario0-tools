/**
 * Create, read and verify PKCS#10 certificate signing requests (RFC 2986).
 *
 * {@link create} signs a request with the subject's private key. {@link parse} reads a request
 * and its requested extensions without checking anything, and {@link verify} checks the
 * proof of possession: that the request was signed by the key it carries. A valid signature
 * does not make the requested names true. A CA decides which names and extensions to issue.
 *
 * @example
 * ```ts
 * import { Csr } from "@d4ario0/pki";
 *
 * async function checkRequest(pem: string) {
 *   const request = Csr.parse(pem);
 *   if (!request.ok) return request;
 *   return Csr.verify(request.value); // Ok(false) for a signature mismatch
 * }
 * ```
 * @module
 */
import { Result, type AsyncResult } from "@d4ario0/stdx/result";
import { CryptoError } from "@d4ario0/stdx/crypto/crypto-error";
import { fail } from "./_internal/crypto.ts";
import * as Asn1 from "./Asn1.ts";
import * as Der from "./Der.ts";
import * as Key from "./Key.ts";
import * as Pem from "./Pem.ts";
import type * as X509 from "./X509.ts";
import { sequence } from "./_internal/asn1.ts";
import { extensionValues, name, settle, type Extensions as ExtensionOptions, type Name } from "./_internal/build.ts";
import { distinguishedName, extensions, type Extensions } from "./_internal/extensions.ts";
import { plan, type SignOptions } from "./_internal/sign.ts";
import { verifySigned, type Signed } from "./_internal/signature.ts";
import { signed } from "./_internal/revocation.ts";

const extensionRequest = "1.2.840.113549.1.9.14";

/** A request attribute other than the extension request, such as challengePassword. */
export interface Attribute {
  /** Attribute OID, such as challengePassword `1.2.840.113549.1.9.7`. */
  readonly oid: string;
  /** DER of each value in the attribute's SET. */
  readonly values: readonly Uint8Array[];
}

/**
 * A parsed, unverified request. Requested extensions are read into the same fields as
 * `X509.Certificate`. Byte arrays are views into the parsed input.
 */
export interface Request extends Signed, Extensions {
  /** Distinguished name in RFC 2253 order. May be empty when SubjectAltName names the subject. */
  readonly subject: string;
  /** DER of the subject name, to copy into a certificate unchanged. */
  readonly subjectDer: Uint8Array;
  /** Subject key algorithm OID. */
  readonly publicKeyAlgorithm: string;
  /** Complete SubjectPublicKeyInfo DER. */
  readonly spki: Uint8Array;
  /** Absent for key algorithms `Key` does not support. Such requests cannot be verified. */
  readonly publicKey?: Key.PublicKey;
  /** Every requested extension in request order. */
  readonly extensions: readonly X509.Extension[];
  /** Requested critical extensions this module does not understand. */
  readonly unhandledCritical: readonly string[];
  /** Attributes other than the extension request. */
  readonly attributes: readonly Attribute[];
}

/** What to put in a new request. See {@link create}. */
export interface CreateOptions extends ExtensionOptions {
  /** May be empty (`[]`) only with a SubjectAltName. */
  readonly subject: Name;
  /** Signature digest and scheme. Defaults follow the key. */
  readonly signature?: SignOptions;
}

export type { Name, NameAttribute, SignOptions } from "./X509.ts";

const invalid = (cause: { message: string }) => new CryptoError({
  operation: "Csr.parse", kind: "InvalidArgument", cause, message: `Csr.parse: ${cause.message}`,
});

const decode = Result.fn(function* (bytes: Uint8Array) {
  const root = yield* Der.parse(bytes);
  const [info, algorithm, bits] = yield* sequence(root, 3);
  const base = yield* signed(info, algorithm, bits);
  const [version, subjectName, spki, attributeSet] = yield* sequence(info, 4);
  if ((yield* Der.integer(version)) !== 0n) return Result.error(invalid({ message: "Expected request version 1" }));
  if (attributeSet.tag !== 0xa0) return Result.error(invalid({ message: "Expected request attributes" }));
  const subject = yield* distinguishedName(subjectName, true);
  const [keyAlgorithm] = yield* sequence(spki, 2);
  const publicKeyAlgorithm = yield* sequence(keyAlgorithm, 1, 2).flatMap(([oid]) => Der.oid(oid));
  const key = Key.readPublic(spki.raw);
  if (!key.ok && key.error.reason._tag !== "UnsupportedAlgorithm") return Result.error(invalid(key.error));
  const attributes: Attribute[] = [];
  let requested: Pick<Request, "extensions" | "unhandledCritical"> & Extensions = { extensions: [], unhandledCritical: [] };
  let seen = false;
  for (const item of yield* Der.children(attributeSet)) {
    const [type, set] = yield* sequence(item, 2);
    const oid = yield* Der.oid(type);
    if (set.tag !== 0x31) return Result.error(invalid({ message: "Expected attribute values" }));
    const values = yield* Der.children(set);
    if (!values.length) return Result.error(invalid({ message: "Empty attribute" }));
    if (oid !== extensionRequest) {
      attributes.push({ oid, values: values.map(value => value.raw) });
      continue;
    }
    if (seen || values.length !== 1) return Result.error(invalid({ message: "Expected one extension request" }));
    seen = true;
    // OpenSSL writes an empty SEQUENCE when no extensions were requested.
    if (values[0].tag === 0x30 && values[0].content.length === 0) continue;
    requested = yield* extensions(values[0]);
  }
  const request: Request = {
    ...base, subject, subjectDer: subjectName.raw, publicKeyAlgorithm, spki: spki.raw,
    ...(key.ok ? { publicKey: key.value } : {}), ...requested, attributes,
  };
  return Result.ok(request);
});

/**
 * Read one DER request or PEM `CERTIFICATE REQUEST` block. Nothing is verified.
 *
 * @param input - DER bytes, or PEM text with one `CERTIFICATE REQUEST` or `NEW CERTIFICATE REQUEST` block.
 * @returns The request, or a CryptoError with kind `InvalidArgument` for malformed input.
 * @example
 * ```ts
 * function requestedNames(pem: string) {
 *   return Csr.parse(pem).map(request => request.subjectAltName);
 * }
 * ```
 * @category parsing
 */
export const parse: (input: Uint8Array | string) => Result<Request, CryptoError> = /* @__PURE__ */ Result.fn(function* parse(input: Uint8Array | string) {
  if (typeof input === "string") {
    const blocks = Pem.decodeAll(input);
    if (!blocks.ok) return yield* Result.error(invalid(blocks.error));
    const found = blocks.value.filter(block => block.label === "CERTIFICATE REQUEST" || block.label === "NEW CERTIFICATE REQUEST");
    if (found.length !== 1) return yield* Result.error(invalid({ message: "Expected one CERTIFICATE REQUEST block" }));
    input = found[0].bytes;
  }
  return yield* decode(input).mapError(error => error instanceof CryptoError && error.operation === "Csr.parse" ? error : invalid(error));
});

/**
 * Check the request's self-signature against its own public key. This proves the requester
 * holds the private key, nothing more.
 *
 * @returns Ok(true) for a valid signature and Ok(false) for a mismatch. Fails with
 *   `UnsupportedAlgorithm` for unsupported keys, SHA-1 signatures and other algorithms.
 * @example
 * ```ts
 * async function valid(request: Csr.Request) {
 *   const proof = await Csr.verify(request);
 *   return proof.ok && proof.value;
 * }
 * ```
 * @category verification
 */
export const verify: (request: Request, options?: X509.VerifyOptions) => AsyncResult<boolean, CryptoError> = /* @__PURE__ */ Result.fn(async function* verify(request: Request, options: X509.VerifyOptions = {}) {
  const operation = "Csr.verify";
  if (!request.publicKey) return fail(operation, "UnsupportedAlgorithm", "Unsupported request key algorithm");
  return verifySigned(operation, request, request.publicKey, options);
});

/**
 * Create and sign a request with the subject's private key. RSA, RSA-PSS, ECDSA and Ed25519
 * keys are supported. Extensions are carried in an extensionRequest attribute, which OpenSSL
 * and most CAs read. The request is parsed and verified before it is returned.
 *
 * @param options - Subject name and requested extensions.
 * @param key - The subject's private key, which signs the request.
 * @returns The DER request. Fails with `InvalidArgument` for invalid fields, `InvalidKey` for
 *   an unusable key and `UnsupportedAlgorithm` for X25519.
 * @example
 * ```ts
 * async function enroll(key: Key.PrivateKey) {
 *   const request = await Csr.create({ subject: [{ type: "CN", value: "device-42" }] }, key);
 *   return request.flatMap(der => Pem.encode("CERTIFICATE REQUEST", der));
 * }
 * ```
 * @category construction
 */
export const create: (options: CreateOptions, key: Key.PrivateKey) => AsyncResult<Uint8Array<ArrayBuffer>, CryptoError> = /* @__PURE__ */ Result.fn(async function* create(options: CreateOptions, key: Key.PrivateKey) {
  const operation = "Csr.create";
  if (!options || !key?.publicKey) return fail(operation, "InvalidArgument", "Expected options and a private key");
  const signer = yield* plan(operation, key, options.signature);
  const spki = yield* Key.toSpki(key.publicKey);
  const subject = yield* name(operation, options.subject);
  const empty = (yield* settle(operation, Der.encode(subject))).length === 2;
  const list = yield* settle(operation, extensionValues(operation, options, empty));
  const attributes = list.length
    ? [Asn1.sequence(Asn1.oid(extensionRequest), Asn1.set(Asn1.sequence(...list)))] : [];
  const info = yield* settle(operation, Der.encode(Asn1.sequence(
    Asn1.integer(0), subject, Asn1.raw(spki), Asn1.implicit(0, Asn1.set(...attributes)))));
  const signature = yield* await signer.sign(info);
  const der = yield* settle(operation, Der.encode(Asn1.sequence(Asn1.raw(info), signer.algorithm, Asn1.bitString(signature))));
  const written = yield* parse(der);
  const valid = yield* await verifySigned(operation, written, key.publicKey,
    options.signature?.provider ? { provider: options.signature.provider } : {});
  return valid ? Result.ok(der) : fail(operation, "ProviderError", "The new signature does not verify");
});
