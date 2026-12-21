import assert from "node:assert/strict";
import { createECDH, createPrivateKey, createPublicKey, sign as nodeSign, verify as nodeVerify } from "node:crypto";
import { test } from "vite-plus/test";
import { Hex } from "@d4ario0/stdx";
// The synchronous signature and key agreement code behind Key, X509, Cms and Tsp.
import { KeyAgreement, Signature } from "../src/_internal/primitives.ts";

const hex = (text: string) => Uint8Array.from(Buffer.from(text, "hex"));
const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const tag = (result: { errorOrNull(): { reason: { _tag: string } } | null }) => result.errorOrNull()?.reason._tag;

const ecdsa = [
  { algorithm: "ECDSA-P256", crv: "P-256", size: 32, node: "prime256v1", hash: "sha256" },
  { algorithm: "ECDSA-P384", crv: "P-384", size: 48, node: "secp384r1", hash: "sha384" },
  { algorithm: "ECDSA-P521", crv: "P-521", size: 66, node: "secp521r1", hash: "sha512" },
] as const;

/** Node key objects for a NIST key pair given as bytes. */
function nodeEcKeys(crv: string, privateKey: Uint8Array, publicKey: Uint8Array) {
  const size = (publicKey.length - 1) / 2;
  const jwk = { kty: "EC", crv, x: b64url(publicKey.subarray(1, 1 + size)), y: b64url(publicKey.subarray(1 + size)) };
  return {
    privateKey: createPrivateKey({ key: { ...jwk, d: b64url(privateKey) }, format: "jwk" }),
    publicKey: createPublicKey({ key: jwk, format: "jwk" }),
  };
}

function nodeOkpKeys(crv: "Ed25519" | "X25519", privateKey: Uint8Array, publicKey: Uint8Array) {
  const jwk = { kty: "OKP", crv, x: b64url(publicKey) };
  return {
    privateKey: createPrivateKey({ key: { ...jwk, d: b64url(privateKey) }, format: "jwk" }),
    publicKey: createPublicKey({ key: jwk, format: "jwk" }),
  };
}

test("Ed25519 matches RFC 8032 test 1 and Node in both directions", () => {
  const privateKey = hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
  const publicKey = Signature.publicKey("Ed25519", privateKey).getOrThrow();
  assert.equal(Hex.encode(publicKey), "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
  const signature = Signature.sign("Ed25519", privateKey, new Uint8Array()).getOrThrow();
  assert.equal(Hex.encode(signature), "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b");
  assert.equal(Signature.verify("Ed25519", publicKey, new Uint8Array(), signature).getOrThrow(), true);

  const pair = Signature.generateKey("Ed25519").getOrThrow();
  const keys = nodeOkpKeys("Ed25519", pair.privateKey, pair.publicKey);
  const ours = Signature.sign("Ed25519", pair.privateKey, "invoice").getOrThrow();
  assert.ok(nodeVerify(null, Buffer.from("invoice"), keys.publicKey, ours));
  const theirs = nodeSign(null, Buffer.from("invoice"), keys.privateKey);
  assert.equal(Signature.verify("Ed25519", pair.publicKey, "invoice", theirs).getOrThrow(), true);
  assert.equal(Signature.verify("Ed25519", pair.publicKey, "invoicE", theirs).getOrThrow(), false);
});

test("ECDSA interoperates with Node for every curve, hash and format, including high-S signatures", () => {
  for (const { algorithm, crv, size, hash } of ecdsa) {
    const pair = Signature.generateKey(algorithm).getOrThrow();
    assert.equal(pair.publicKey.length, 1 + 2 * size);
    assert.deepEqual(Signature.publicKey(algorithm, pair.privateKey).getOrThrow(), pair.publicKey);
    const keys = nodeEcKeys(crv, pair.privateKey, pair.publicKey);
    for (const [ours, theirs] of [["SHA-256", "sha256"], ["SHA-384", "sha384"], ["SHA-512", "sha512"]] as const) {
      for (const format of ["raw", "der"] as const) {
        const dsaEncoding = format === "raw" ? "ieee-p1363" : "der";
        const options = { hash: ours, format };
        const signature = Signature.sign(algorithm, pair.privateKey, "data", options).getOrThrow();
        assert.ok(nodeVerify(theirs, Buffer.from("data"), { key: keys.publicKey, dsaEncoding }, signature), `${algorithm} ${ours} ${format}`);
        // Node signs with random k, so about half of these signatures are high-S.
        for (let i = 0; i < 8; i++) {
          const native = nodeSign(theirs, Buffer.from("data"), { key: keys.privateKey, dsaEncoding });
          assert.equal(Signature.verify(algorithm, pair.publicKey, "data", native, options).getOrThrow(), true);
        }
      }
    }
    // The default hash is the curve's own.
    const signature = Signature.sign(algorithm, pair.privateKey, "x").getOrThrow();
    assert.equal(signature.length, 2 * size);
    assert.ok(nodeVerify(hash, Buffer.from("x"), { key: keys.publicKey, dsaEncoding: "ieee-p1363" }, signature));
  }
});

test("ECDSA signing is deterministic and low-S, and verification accepts compressed keys", () => {
  const pair = Signature.generateKey("ECDSA-P256").getOrThrow();
  const half = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n / 2n;
  for (let i = 0; i < 20; i++) {
    const signature = Signature.sign("ECDSA-P256", pair.privateKey, `m${i}`).getOrThrow();
    assert.deepEqual(Signature.sign("ECDSA-P256", pair.privateKey, `m${i}`).getOrThrow(), signature);
    assert.ok(BigInt("0x" + Hex.encode(signature.subarray(32))) <= half);
  }
  const compressed = Signature.publicKey("ECDSA-P256", pair.privateKey, { compressed: true }).getOrThrow();
  assert.equal(compressed.length, 33);
  const signature = Signature.sign("ECDSA-P256", pair.privateKey, "m").getOrThrow();
  assert.equal(Signature.verify("ECDSA-P256", compressed, "m", signature).getOrThrow(), true);
});

test("signatures interoperate with Web Crypto", async () => {
  const { subtle } = globalThis.crypto;
  const cases: [Signature.Algorithm, EcKeyGenParams | Algorithm][] = [
    ["Ed25519", { name: "Ed25519" }],
    ["ECDSA-P256", { name: "ECDSA", namedCurve: "P-256" }],
  ];
  for (const [algorithm, params] of cases) {
    const web = await subtle.generateKey(params, true, ["sign", "verify"]) as CryptoKeyPair;
    const raw = new Uint8Array(await subtle.exportKey("raw", web.publicKey));
    const d = (await subtle.exportKey("jwk", web.privateKey)).d!;
    const privateKey = Uint8Array.from(Buffer.from(d, "base64url"));
    const usage = { ...params, hash: "SHA-256" };
    const ours = Signature.sign(algorithm, privateKey, "web").getOrThrow();
    assert.ok(await subtle.verify(usage, web.publicKey, ours, new TextEncoder().encode("web")));
    const theirs = new Uint8Array(await subtle.sign(usage, web.privateKey, new TextEncoder().encode("web")));
    assert.equal(Signature.verify(algorithm, raw, "web", theirs).getOrThrow(), true);
  }
});

test("signature errors are typed and mismatches are Ok(false)", () => {
  const ed = Signature.generateKey("Ed25519").getOrThrow();
  const ec = Signature.generateKey("ECDSA-P256").getOrThrow();
  const signature = Signature.sign("ECDSA-P256", ec.privateKey, "m").getOrThrow();
  assert.equal(tag(Signature.generateKey("RSA" as never)), "UnsupportedAlgorithm");
  assert.equal(tag(Signature.sign("Ed25519", ed.privateKey, "m", { hash: "SHA-256" })), "InvalidArgument");
  assert.equal(tag(Signature.sign("ECDSA-P256", ec.privateKey, "m", { hash: "SHA-1" as never })), "UnsupportedAlgorithm");
  assert.equal(tag(Signature.sign("ECDSA-P256", ec.privateKey, "m", { format: "jose" as never })), "InvalidArgument");
  assert.equal(tag(Signature.publicKey("Ed25519", ed.privateKey, { compressed: true })), "InvalidArgument");
  // Private scalars must be in [1, n - 1].
  for (const key of [new Uint8Array(32), new Uint8Array(32).fill(0xff), new Uint8Array(31), ed.privateKey.subarray(1)])
    assert.equal(tag(Signature.sign("ECDSA-P256", key, "m")), "InvalidKey");
  assert.equal(tag(Signature.sign("Ed25519", new Uint8Array(31), "m")), "InvalidKey");
  // A point off the curve is an invalid key, not a failed verification.
  const offCurve = ec.publicKey.slice();
  offCurve[64]! ^= 1;
  for (const key of [offCurve, new Uint8Array(65), Uint8Array.of(0), ec.publicKey.subarray(1)])
    assert.equal(tag(Signature.verify("ECDSA-P256", key, "m", signature)), "InvalidKey");
  assert.equal(tag(Signature.verify("Ed25519", new Uint8Array(31), "m", new Uint8Array(64))), "InvalidKey");
  // Wrong, truncated, empty or wrongly formatted signatures are mismatches.
  for (const bad of [signature.subarray(1), new Uint8Array(), new Uint8Array(64), signature.map((b, i) => i === 5 ? b ^ 1 : b)])
    assert.equal(Signature.verify("ECDSA-P256", ec.publicKey, "m", bad).getOrThrow(), false);
  assert.equal(Signature.verify("ECDSA-P256", ec.publicKey, "m", signature, { format: "der" }).getOrThrow(), false);
  assert.equal(Signature.verify("Ed25519", ed.publicKey, "m", new Uint8Array(64)).getOrThrow(), false);
});

test("X25519 public keys match RFC 7748 section 6.1 and Node", () => {
  const alice = hex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
  const bob = hex("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb");
  assert.equal(Hex.encode(KeyAgreement.publicKey("X25519", alice).getOrThrow()), "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a");
  assert.equal(Hex.encode(KeyAgreement.publicKey("X25519", bob).getOrThrow()), "de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f");
  const ours = KeyAgreement.generateKey("X25519").getOrThrow();
  const native = createPublicKey(nodeOkpKeys("X25519", ours.privateKey, ours.publicKey).privateKey).export({ format: "jwk" });
  assert.equal(native.x, b64url(ours.publicKey));
  assert.equal(tag(KeyAgreement.publicKey("X25519", new Uint8Array(31))), "InvalidKey");
});

test("ECDH public keys match Node for every curve, compressed or not", () => {
  for (const { algorithm, node } of ecdsa.map(c => ({ ...c, algorithm: c.algorithm.replace("ECDSA", "ECDH") as KeyAgreement.Algorithm }))) {
    const ours = KeyAgreement.generateKey(algorithm).getOrThrow();
    const reference = createECDH(node);
    reference.setPrivateKey(ours.privateKey);
    assert.deepEqual(Buffer.from(ours.publicKey), reference.getPublicKey(null, "uncompressed"));
    const compressed = KeyAgreement.publicKey(algorithm, ours.privateKey, { compressed: true }).getOrThrow();
    assert.deepEqual(Buffer.from(compressed), reference.getPublicKey(null, "compressed"));
  }
  assert.equal(tag(KeyAgreement.generateKey("ECDH-P192" as never)), "UnsupportedAlgorithm");
  assert.equal(tag(KeyAgreement.publicKey("X25519", new Uint8Array(32), { compressed: false })), "InvalidArgument");
});

test("key generation without secure randomness fails instead of falling back", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto")!;
  try {
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: undefined });
    for (const result of [Signature.generateKey("Ed25519"), Signature.generateKey("ECDSA-P384"),
      KeyAgreement.generateKey("X25519"), KeyAgreement.generateKey("ECDH-P256")])
      assert.equal(tag(result), "ProviderUnavailable");
  } finally {
    Object.defineProperty(globalThis, "crypto", original);
  }
});
