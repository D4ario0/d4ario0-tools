import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync, hkdfSync, pbkdf2Sync } from "node:crypto";
import { test } from "vite-plus/test";
import { Crypto, Hex, Redacted, Utf8 } from "@d4ario0/stdx";
import { assertError } from "@d4ario0/stdx/Testing";
import { NodeCrypto } from "@d4ario0/stdx/Runtime/Node";

const { Hash, Mac, Kdf, Cipher, Rsa } = NodeCrypto;
const key = new Uint8Array(32).fill(7);
const text = (bytes: Uint8Array) => Utf8.decode(bytes).getOrThrow();

test("digests match Web Crypto, and legacy and SHA-3 algorithms work", async () => {
  const web = (await Crypto.Hash.digest("abc")).getOrThrow();
  assert.deepEqual(Hash.digest("SHA-256", "abc").getOrThrow(), web);
  assert.equal(Hex.encode(Hash.digest("SHA-1", "abc").getOrThrow()), "a9993e364706816aba3e25717850c26c9cd0d89d");
  assert.equal(Hex.encode(Hash.digest("MD5", "abc").getOrThrow()), createHash("md5").update("abc").digest("hex"));
  assert.equal(Hex.encode(Hash.digest("SHA3-256", "abc").getOrThrow()), createHash("sha3-256").update("abc").digest("hex"));
  assertError(Hash.digest("nope" as never, "abc"));
});

test("HMAC matches Web Crypto, supports SHA-1, verifies in constant time and rejects empty keys", async () => {
  const tag = Mac.hmac("SHA-256", "k", "m").getOrThrow();
  const webKey = (await Crypto.Mac.key(Utf8.encode("k"))).getOrThrow();
  const webTag = (await Crypto.Mac.sign("m", webKey)).getOrThrow();
  assert.deepEqual(tag, webTag);
  assert.equal(Hex.encode(Mac.hmac("SHA-1", "k", "m").getOrThrow()), createHmac("sha1", "k").update("m").digest("hex"));
  assert.equal(Mac.verify("SHA-256", "k", "m", tag).getOrThrow(), true);
  assert.equal(Mac.verify("SHA-256", "k", "m", tag.subarray(1)).getOrThrow(), false);
  assert.equal(Mac.hmac("SHA-256", "", "m").error?.reason._tag, "InvalidKey");
});

test("HKDF, PBKDF2 and scrypt match node:crypto and accept redacted passwords", () => {
  assert.deepEqual(
    Kdf.hkdf("SHA-256", "ikm", { salt: "salt", info: "info", length: 42 }).getOrThrow(),
    new Uint8Array(hkdfSync("sha256", "ikm", "salt", "info", 42)),
  );
  const options = { salt: "s", iterations: 10, length: 20 };
  assert.deepEqual(Kdf.pbkdf2("SHA-1", "pw", options).getOrThrow(), new Uint8Array(pbkdf2Sync("pw", "s", 10, 20, "sha1")));
  assert.deepEqual(
    Kdf.pbkdf2("SHA-1", Redacted.make("pw"), options).getOrThrow(),
    Kdf.pbkdf2("SHA-1", "pw", options).getOrThrow(),
  );
  assert.equal(Kdf.scrypt("pw", { salt: "s", length: 16, N: 1024 }).getOrThrow().length, 16);
});

test("AES-CBC round-trips and rejects bad keys, IVs and padding", () => {
  const iv16 = new Uint8Array(16);
  const sealed = Cipher.aesCbc.encrypt(key, iv16, "hello").getOrThrow();
  assert.equal(text(Cipher.aesCbc.decrypt(key, iv16, sealed).getOrThrow()), "hello");
  assert.equal(Cipher.aesCbc.encrypt(new Uint8Array(5), iv16, "x").error?.reason._tag, "InvalidKey");
  assert.equal(Cipher.aesCbc.encrypt(key, new Uint8Array(8), "x").error?.reason._tag, "InvalidArgument");
  assert.equal(Cipher.aesCbc.decrypt(new Uint8Array(32).fill(1), iv16, sealed).error?.reason._tag, "DecryptionFailed");
});

test("AEAD interoperates with Web Crypto Aead in both directions", async () => {
  const node = Cipher.aead("AES-GCM", key);
  const web = (await Crypto.Aead.key(key)).getOrThrow();

  const fromNode = node.seal("secret", { additionalData: "v1" }).getOrThrow();
  assert.equal(text((await Crypto.Aead.decrypt(fromNode, web, { additionalData: "v1" })).getOrThrow()), "secret");

  const fromWeb = (await Crypto.Aead.encrypt("secret", web, { additionalData: "v1" })).getOrThrow();
  assert.equal(text(node.open(fromWeb, { additionalData: "v1" }).getOrThrow()), "secret");
  assert.equal(node.open(fromWeb).error?.reason._tag, "DecryptionFailed");
});

test("ChaCha20-Poly1305 round-trips and rejects wrong key lengths", () => {
  const chacha = Cipher.aead("ChaCha20-Poly1305", key);
  const sealed = chacha.seal("secret").getOrThrow();
  assert.equal(text(chacha.open(sealed).getOrThrow()), "secret");
  assert.equal(Cipher.aead("ChaCha20-Poly1305", new Uint8Array(16)).seal("x").error?.reason._tag, "InvalidKey");
  assert.equal(chacha.open({ iv: new Uint8Array(8), ciphertext: sealed.ciphertext }).error?.reason._tag, "InvalidArgument");
  assert.equal(chacha.open({ iv: sealed.iv, ciphertext: new Uint8Array(4) }).error?.reason._tag, "DecryptionFailed");
});

test("RSA: PKCS#8 import, SHA-1 and SHA-256 signatures, PSS, OAEP and JWK", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const der = new Uint8Array(privateKey.export({ format: "der", type: "pkcs8" }));
  const imported = Rsa.importPrivateKey(der).getOrThrow();
  const pub = Rsa.publicKey(imported).getOrThrow();
  for (const algorithm of ["SHA-1", "SHA-256"] as const) {
    for (const padding of ["pkcs1", "pss"] as const) {
      const signature = Rsa.sign(algorithm, imported, "doc", { padding }).getOrThrow();
      assert.equal(Rsa.verify(algorithm, pub, "doc", signature, { padding }).getOrThrow(), true);
      assert.equal(Rsa.verify(algorithm, pub, "other", signature, { padding }).getOrThrow(), false);
    }
  }
  for (const hash of ["SHA-1", "SHA-256"] as const) {
    const box = Rsa.encrypt(pub, "hi", { hash }).getOrThrow();
    assert.equal(text(Rsa.decrypt(imported, box, { hash }).getOrThrow()), "hi");
  }
  assert.equal(Rsa.decrypt(imported, new Uint8Array(256)).error?.reason._tag, "DecryptionFailed");
  assert.equal(Rsa.exportJwk(imported).getOrThrow().kty, "RSA");
  assert.equal("d" in Rsa.exportJwk(imported).getOrThrow(), false);
  assertError(Rsa.importPrivateKey(new Uint8Array(10)));
});

test("the adapter reuses std's CryptoError and SecureRandom", () => {
  assert.equal(NodeCrypto.CryptoError, Crypto.CryptoError);
  assert.equal(NodeCrypto.SecureRandom.randomBytes(8).getOrThrow().length, 8);
});

test("Triple DES round-trips with two- and three-key sizes when the build has it", () => {
  if (!Cipher.hasTripleDes()) {
    assert.equal(Cipher.tripleDesCbc.encrypt(new Uint8Array(24), new Uint8Array(8), "x").error?.reason._tag, "UnsupportedAlgorithm");
    return;
  }
  const iv = new Uint8Array(8);
  for (const size of [16, 24]) {
    const k = new Uint8Array(size).fill(3);
    const sealed = Cipher.tripleDesCbc.encrypt(k, iv, "legacy").getOrThrow();
    assert.equal(text(Cipher.tripleDesCbc.decrypt(k, iv, sealed).getOrThrow()), "legacy");
  }
  assert.equal(Cipher.tripleDesCbc.encrypt(new Uint8Array(20), iv, "x").error?.reason._tag, "InvalidKey");
  assert.equal(Cipher.tripleDesCbc.encrypt(new Uint8Array(24), new Uint8Array(16), "x").error?.reason._tag, "InvalidArgument");
});
