import { unwrapError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vite-plus/test";
import { Asn1, Der, Key, Pem } from "@d4ario0/pki";

type Pair = { privateKey: KeyObject; publicKey: KeyObject };
const pairs: Record<string, Pair> = {
  rsa: generateKeyPairSync("rsa", { modulusLength: 2048 }),
  pss: generateKeyPairSync("rsa-pss", { modulusLength: 2048, hashAlgorithm: "sha256", mgf1HashAlgorithm: "sha256", saltLength: 32 } as never) as Pair,
  pssBare: generateKeyPairSync("rsa-pss", { modulusLength: 2048 }) as Pair,
  p256: generateKeyPairSync("ec", { namedCurve: "P-256" }),
  p384: generateKeyPairSync("ec", { namedCurve: "P-384" }),
  p521: generateKeyPairSync("ec", { namedCurve: "P-521" }),
  ed25519: generateKeyPairSync("ed25519"),
  x25519: generateKeyPairSync("x25519"),
};

const der = (key: KeyObject, type: "spki" | "pkcs8" | "pkcs1" | "sec1") =>
  new Uint8Array(key.export({ type, format: "der" } as never) as Buffer);
const pem = (key: KeyObject, type: "spki" | "pkcs8" | "pkcs1" | "sec1") =>
  key.export({ type, format: "pem" } as never) as string;
const kind = (key: Key.PublicKey) => key.type;

test("SPKI and PKCS#8 round-trip to Node's exact bytes for every key type", () => {
  for (const [name, { privateKey, publicKey }] of Object.entries(pairs)) {
    const spki = der(publicKey, "spki");
    const pkcs8 = der(privateKey, "pkcs8");
    const pub = Key.readPublic(spki).getOrThrow();
    const priv = Key.readPrivate(pkcs8).getOrThrow();
    assert.ok(Key.matches(pub, priv.publicKey), name);
    assert.deepEqual(Key.toSpki(pub).getOrThrow(), spki, name);
    assert.deepEqual(Key.toPkcs8(priv).getOrThrow(), pkcs8, name);
    assert.deepEqual(Key.readPublic(pem(publicKey, "spki")).getOrThrow(), pub, name);
    assert.deepEqual(Key.readPrivate(pem(privateKey, "pkcs8")).getOrThrow(), priv, name);
  }
});

test("Key fields agree with Node's JWK", () => {
  const rsa = Key.readPublic(der(pairs.rsa.publicKey, "spki")).getOrThrow();
  const jwk = pairs.rsa.publicKey.export({ format: "jwk" });
  assert.equal(rsa.type, "RSA");
  if (rsa.type !== "RSA") return;
  assert.equal(Buffer.from(rsa.modulus).toString("base64url"), jwk.n);
  assert.equal(Buffer.from(rsa.exponent).toString("base64url"), jwk.e);

  const pss = Key.readPublic(der(pairs.pss.publicKey, "spki")).getOrThrow();
  assert.deepEqual(pss.type === "RSA-PSS" && pss.parameters, { hash: "SHA-256", mgfHash: "SHA-256", saltLength: 32 });
  const bare = Key.readPublic(der(pairs.pssBare.publicKey, "spki")).getOrThrow();
  assert.equal(bare.type === "RSA-PSS" && bare.parameters, undefined);

  for (const [name, curve, size] of [["p256", "P-256", 32], ["p384", "P-384", 48], ["p521", "P-521", 66]] as const) {
    const { privateKey, publicKey } = pairs[name];
    const key = Key.readPrivate(der(privateKey, "pkcs8")).getOrThrow();
    const ec = privateKey.export({ format: "jwk" });
    assert.ok(key.publicKey.type === "EC");
    if (key.publicKey.type !== "EC") return;
    assert.equal(key.publicKey.curve, curve);
    assert.equal(key.secret.length, size);
    assert.equal(Buffer.from(key.secret).toString("base64url"), ec.d);
    assert.deepEqual(key.publicKey.point, new Uint8Array(Buffer.concat([
      Buffer.of(4), Buffer.from(ec.x!, "base64url"), Buffer.from(ec.y!, "base64url"),
    ])));
    assert.deepEqual(Key.readPublic(der(publicKey, "spki")).getOrThrow(), key.publicKey);
  }

  for (const name of ["ed25519", "x25519"] as const) {
    const key = Key.readPrivate(der(pairs[name].privateKey, "pkcs8")).getOrThrow();
    const jwk = pairs[name].privateKey.export({ format: "jwk" });
    assert.equal(Buffer.from(key.secret).toString("base64url"), jwk.d);
    assert.equal(kind(key.publicKey), name === "ed25519" ? "Ed25519" : "X25519");
    assert.ok(key.publicKey.type === "Ed25519" || key.publicKey.type === "X25519");
    assert.equal(Buffer.from(key.publicKey.key).toString("base64url"), jwk.x);
  }
});

test("PKCS#1 and SEC1 read to the same keys as PKCS#8", () => {
  const { privateKey, publicKey } = pairs.rsa;
  const rsa = Key.readPrivate(der(privateKey, "pkcs8")).getOrThrow();
  assert.deepEqual(Key.readPrivate(der(privateKey, "pkcs1")).getOrThrow(), rsa);
  assert.deepEqual(Key.readPrivate(pem(privateKey, "pkcs1")).getOrThrow(), rsa);
  assert.deepEqual(Key.readPublic(der(publicKey, "pkcs1")).getOrThrow(), rsa.publicKey);
  assert.deepEqual(Key.readPublic(pem(publicKey, "pkcs1")).getOrThrow(), rsa.publicKey);
  assert.deepEqual(rsa.secret, der(privateKey, "pkcs1"));

  for (const name of ["p256", "p384", "p521"] as const) {
    const ec = Key.readPrivate(der(pairs[name].privateKey, "pkcs8")).getOrThrow();
    assert.deepEqual(Key.readPrivate(der(pairs[name].privateKey, "sec1")).getOrThrow(), ec);
    // OpenSSL's ecparam output puts an EC PARAMETERS block before the key.
    const text = "-----BEGIN EC PARAMETERS-----\nBggqhkjOPQMBBw==\n-----END EC PARAMETERS-----\n" + pem(pairs[name].privateKey, "sec1");
    assert.deepEqual(Key.readPrivate(text).getOrThrow(), ec);
  }
});

test("Written keys import into Node and sign", () => {
  for (const [name, { privateKey }] of Object.entries(pairs)) {
    const key = Key.readPrivate(der(privateKey, "pkcs8")).getOrThrow();
    const imported = createPrivateKey({ key: Buffer.from(Key.toPkcs8(key).getOrThrow()), format: "der", type: "pkcs8" });
    assert.equal(imported.asymmetricKeyType, privateKey.asymmetricKeyType, name);
    const pub = createPublicKey({ key: Buffer.from(Key.toSpki(key.publicKey).getOrThrow()), format: "der", type: "spki" });
    assert.ok(pub.equals(createPublicKey(privateKey)), name);
  }
});

test("Encrypted PKCS#8 interoperates with Node and OpenSSL", () => {
  for (const name of ["rsa", "p256", "ed25519"] as const) {
    const { privateKey } = pairs[name];
    const expected = Key.readPrivate(der(privateKey, "pkcs8")).getOrThrow();
    for (const cipher of ["aes-256-cbc", "aes-128-cbc", "des-ede3-cbc"]) {
      const encrypted = privateKey.export({ type: "pkcs8", format: "pem", cipher, passphrase: "pässword" }) as string;
      assert.deepEqual(Key.readPrivate(encrypted, { password: "pässword" }).getOrThrow(), expected, name + cipher);
      const wrong = Key.readPrivate(encrypted, { password: "wrong" });
      assert.equal(unwrapError(wrong).reason._tag, "DecryptionFailed");
    }
    const ours = Key.encryptPkcs8(expected, "pässword", { iterations: 1000 }).getOrThrow();
    const back = createPrivateKey({ key: Buffer.from(ours), format: "der", type: "pkcs8", passphrase: "pässword" });
    assert.ok(back.equals(privateKey), name);
    assert.deepEqual(Key.readPrivate(ours, { password: "pässword" }).getOrThrow(), expected);
    assert.notDeepEqual(Key.encryptPkcs8(expected, "pässword", { iterations: 1000 }).getOrThrow(), ours);
    const missing = Key.readPrivate(ours);
    assert.equal(unwrapError(missing).reason._tag, "InvalidArgument");
  }

  const dir = mkdtempSync(join(tmpdir(), "pki-key-"));
  try {
    const pkcs8 = Key.toPkcs8(Key.readPrivate(der(pairs.p384.privateKey, "pkcs8")).getOrThrow()).getOrThrow();
    writeFileSync(join(dir, "key.der"), pkcs8);
    // OpenSSL's legacy PKCS#12 PBE (3DES, SHA-1) is still common in old Java and OpenSSL files.
    execFileSync("openssl", ["pkcs8", "-topk8", "-inform", "DER", "-in", "key.der", "-out", "legacy.pem",
      "-v1", "PBE-SHA1-3DES", "-passout", "pass:secret"], { cwd: dir, stdio: "pipe" });
    const legacy = Key.readPrivate(readFileSync(join(dir, "legacy.pem"), "utf8"), { password: "secret" }).getOrThrow();
    assert.deepEqual(Key.toPkcs8(legacy).getOrThrow(), pkcs8);
    const ours = Key.encryptPkcs8(legacy, "secret", { iterations: 1000 }).getOrThrow();
    writeFileSync(join(dir, "ours.der"), ours);
    const out = execFileSync("openssl", ["pkcs8", "-inform", "DER", "-in", "ours.der", "-passin", "pass:secret",
      "-outform", "DER"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    // OpenSSL writes the decrypted key as SEC1, so compare the re-encoded PKCS#8.
    assert.deepEqual(Key.toPkcs8(Key.readPrivate(new Uint8Array(out)).getOrThrow()).getOrThrow(), pkcs8);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Inconsistent and malformed keys are rejected", () => {
  // RSA: change the last byte of the public exponent field in PKCS#1 to break e·d ≡ 1.
  const pkcs1 = der(pairs.rsa.privateKey, "pkcs1");
  const key = Key.readPrivate(pkcs1).getOrThrow();
  assert.ok(key.publicKey.type === "RSA");
  if (key.publicKey.type !== "RSA") return;
  const at = Buffer.from(pkcs1).indexOf(Buffer.from([2, 3, 1, 0, 1]));
  const broken = new Uint8Array(pkcs1);
  broken[at + 4] = 3;
  assert.equal(unwrapError(Key.readPrivate(broken)).reason._tag, "InvalidKey");

  // EC: a public key that does not belong to the scalar.
  const other = Key.readPrivate(der(pairs.p256.privateKey, "pkcs8")).getOrThrow();
  const fresh = Key.readPublic(der(generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey, "spki")).getOrThrow();
  assert.equal(unwrapError(Key.toPkcs8({ ...other, publicKey: fresh })).reason._tag, "InvalidKey");
  const sec1 = der(pairs.p256.privateKey, "sec1");
  const tampered = new Uint8Array(sec1);
  tampered[tampered.length - 1] ^= 1;
  assert.equal(unwrapError(Key.readPrivate(tampered)).reason._tag, "InvalidKey");

  // A point off the curve.
  assert.ok(fresh.type === "EC");
  if (fresh.type !== "EC") return;
  const off = new Uint8Array(fresh.point);
  off[off.length - 1] ^= 1;
  assert.equal(unwrapError(Key.toSpki({ ...fresh, point: off })).reason._tag, "InvalidKey");

  // Compressed points are accepted and returned uncompressed.
  const point = fresh.point;
  const compressed = Uint8Array.of(2 + (point[64] & 1), ...point.subarray(1, 33));
  const spki = Der.encode(Asn1.sequence(
    Asn1.sequence(Asn1.oid("1.2.840.10045.2.1"), Asn1.oid("1.2.840.10045.3.1.7")), Asn1.bitString(compressed)));
  assert.deepEqual(Key.readPublic(spki.getOrThrow()).getOrThrow(), fresh);

  // Unsupported algorithms and stray input.
  const dsa = generateKeyPairSync("dsa", { modulusLength: 2048, divisorLength: 256 });
  assert.equal(unwrapError(Key.readPublic(der(dsa.publicKey, "spki"))).reason._tag, "UnsupportedAlgorithm");
  assert.equal(unwrapError(Key.readPrivate(der(dsa.privateKey, "pkcs8"))).reason._tag, "UnsupportedAlgorithm");
  assert.equal(unwrapError(Key.readPublic(der(pairs.rsa.publicKey, "spki").subarray(1))).reason._tag, "InvalidKey");
  assert.equal(unwrapError(Key.readPublic(pem(pairs.rsa.publicKey, "spki").repeat(2))).reason._tag, "InvalidKey");
  assert.equal(unwrapError(Key.readPrivate(Pem.encode("CERTIFICATE", der(pairs.rsa.publicKey, "spki")).getOrThrow())).reason._tag, "InvalidKey");
  assert.equal(unwrapError(Key.encryptPkcs8(key, "x", { iterations: 10 })).reason._tag, "InvalidArgument");
  assert.ok(!Key.matches(key.publicKey, { ...key.publicKey, exponent: Uint8Array.of(3) }));
  assert.ok(Key.matches(key.publicKey, { ...key.publicKey, type: "RSA-PSS" }));
});
