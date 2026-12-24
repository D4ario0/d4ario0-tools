import { assertError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { pbkdf2Sync, createCipheriv } from "node:crypto";
import { Hex, Result } from "@d4ario0/stdx";
import { CryptoError, isCryptoError } from "@d4ario0/stdx/crypto";
import * as Web from "@d4ario0/stdx/crypto";
import * as WebCrypto from "@d4ario0/stdx/crypto/web-crypto";
import type { Reason } from "@d4ario0/stdx/crypto/crypto-error";

function failure<T>(result: Result<T, CryptoError>, reason: Reason) {
  assertError(result);
  assert.ok(isCryptoError(result.error));
  assert.equal(result.error.reason._tag, reason);
}


test("provider failures are typed", async () => {
  assert.equal(WebCrypto.get().getOrThrow(), crypto);
  failure(WebCrypto.get({} as Crypto), "ProviderUnavailable");
  failure(await Web.Aead.generateKey({ provider: {} as Crypto }), "ProviderUnavailable");
  failure(await Web.Hash.digest("", "MD5" as Web.Hash.Algorithm), "UnsupportedAlgorithm");
});

test("AES-GCM authenticates ciphertext, IV and additional data", async () => {
  const key = (await Web.Aead.generateKey()).getOrThrow();
  assert.equal(key.extractable, false);
  const options = { additionalData: "tenant" };
  const sealed = (await Web.Aead.encrypt("café", key, options)).getOrThrow();
  assert.equal(sealed.iv.length, 12);
  assert.notDeepEqual((await Web.Aead.encrypt("café", key, options)).getOrThrow().iv, sealed.iv);
  assert.equal(new TextDecoder().decode((await Web.Aead.decrypt(sealed, key, options)).getOrThrow()), "café");
  failure(await Web.Aead.decrypt(sealed, key), "DecryptionFailed");
  failure(await Web.Aead.decrypt(sealed, (await Web.Aead.generateKey()).getOrThrow(), options), "DecryptionFailed");
  for (const bytes of [sealed.iv, sealed.ciphertext]) {
    bytes[0]! ^= 1;
    failure(await Web.Aead.decrypt(sealed, key, options), "DecryptionFailed");
    bytes[0]! ^= 1;
  }
  failure(await Web.Aead.decrypt({ ...sealed, iv: new Uint8Array(8) }, key), "InvalidArgument");
  failure(await Web.KeyFormat.encode(key, "raw"), "InvalidKey");
  failure(await Web.Aead.key(new Uint8Array(15)), "InvalidKey");
});

test("AES-GCM known answer for zero key, IV and empty message", async () => {
  const key = (await Web.Aead.key(new Uint8Array(16))).getOrThrow();
  const sealed = { iv: new Uint8Array(12), ciphertext: Hex.decode("58e2fccefa7e3061367f1d57a4e7455a").getOrThrow() };
  assert.equal((await Web.Aead.decrypt(sealed, key)).getOrThrow().length, 0);
});

test("RFC 5869 A.1 HKDF and PBKDF2 cross-check", async () => {
  const salt = Hex.decode("000102030405060708090a0b0c").getOrThrow();
  const bytes = await Web.Kdf.hkdf(new Uint8Array(22).fill(11), {
    salt, info: Hex.decode("f0f1f2f3f4f5f6f7f8f9").getOrThrow(), length: 42,
  });
  assert.equal(Hex.encode(bytes.getOrThrow()),
    "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865");
  const out = await Web.Kdf.pbkdf2("mañana", { salt, hash: "SHA-512", iterations: 1000, length: 40 });
  assert.equal(Hex.encode(out.getOrThrow()), pbkdf2Sync("mañana", salt, 1000, 40, "sha512").toString("hex"));
  failure(await Web.Kdf.pbkdf2("x", { salt, iterations: 0 }), "InvalidArgument");
  failure(await Web.Kdf.hkdf(salt, { salt, info: "", length: 0.5 }), "InvalidArgument");
});

test("salted password records distinguish invalid records and mismatches", async () => {
  const record = (await Web.Password.hash("mañana")).getOrThrow();
  assert.match(record, /^\$sh_\$v1\$pbkdf2-sha256\$600000\$[\w-]{22}\$[\w-]{43}$/);
  assert.notEqual(record, (await Web.Password.hash("mañana")).getOrThrow());
  assert.equal((await Web.Password.verify("mañana", record)).getOrThrow(), true);
  assert.equal((await Web.Password.verify("wrong", record)).getOrThrow(), false);
  for (const invalid of ["", record.slice(1), record.replace("600000", "9999999"), record + "x", record.replace("$sh_$", "$modus$")]) {
    failure(await Web.Password.verify("x", invalid), "InvalidPasswordHash");
  }
  failure(await Web.Password.hash("\ud800"), "InvalidArgument");
  failure(await Web.Password.hash("x", { iterations: 1 }), "InvalidArgument");
});

for (const algorithm of ["Ed25519", "ECDSA", "RSA-PSS", "RSASSA-PKCS1-v1_5"] as const) {
  test(algorithm + " signs, verifies and rejects tampered input", async () => {
    const pair = (await Web.Signature.generateKey(algorithm)).getOrThrow();
    assert.equal(pair.privateKey.extractable, false);
    const signature = (await Web.Signature.sign("hello", pair.privateKey)).getOrThrow();
    assert.equal((await Web.Signature.verify("hello", signature, pair.publicKey)).getOrThrow(), true);
    assert.equal((await Web.Signature.verify("other", signature, pair.publicKey)).getOrThrow(), false);
    failure(await Web.Signature.sign("hello", pair.publicKey), "InvalidKey");
  });
}

test("RSASSA-PKCS1-v1_5 works with imported SHA-1 and SHA-256 keys", async () => {
  const pair = (await Web.Signature.generateKey("RSASSA-PKCS1-v1_5", { extractable: true })).getOrThrow();
  assert.equal((pair.privateKey.algorithm as RsaHashedKeyAlgorithm).hash.name, "SHA-256");
  const pkcs8 = (await Web.KeyFormat.encode(pair.privateKey, "pkcs8")).getOrThrow();
  const jwk = (await Web.KeyFormat.encode(pair.publicKey, "jwk")).getOrThrow();
  for (const hash of ["SHA-1", "SHA-256"]) {
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash };
    const privateKey = (await Web.KeyFormat.decode(pkcs8, "pkcs8", { algorithm, usages: ["sign"] })).getOrThrow();
    // Only the modulus and exponent, as a signer read from a certificate would have them.
    const publicKey = (await Web.KeyFormat.decode({ kty: "RSA", n: jwk.n, e: jwk.e }, "jwk",
      { algorithm, usages: ["verify"] })).getOrThrow();
    const signature = (await Web.Signature.sign("<SignedInfo/>", privateKey)).getOrThrow();
    assert.equal(signature.length, 384);
    assert.deepEqual((await Web.Signature.sign("<SignedInfo/>", privateKey)).getOrThrow(), signature, "deterministic");
    assert.equal((await Web.Signature.verify("<SignedInfo/>", signature, publicKey)).getOrThrow(), true);
    assert.equal((await Web.Signature.verify("<SignedInfo />", signature, publicKey)).getOrThrow(), false);
  }
  const pssSha1 = (await Web.KeyFormat.decode(pkcs8, "pkcs8", {
    algorithm: { name: "RSA-PSS", hash: "SHA-1" }, usages: ["sign"] })).getOrThrow();
  failure(await Web.Signature.sign("x", pssSha1), "InvalidKey");
});

test("PEM, JWK and binary asymmetric key round trips", async () => {
  const pair = (await Web.Signature.generateKey("Ed25519", { extractable: true })).getOrThrow();
  for (const key of [pair.privateKey, pair.publicKey]) {
    const binary = key.type === "private" ? "pkcs8" : "spki";
    for (const format of [binary, "jwk", "pem"] as const) {
      const encoded = (await Web.KeyFormat.encode(key, format)).getOrThrow();
      const restored = (await Web.KeyFormat.decode(encoded, format, {
        algorithm: "Ed25519", usages: key.usages, extractable: true,
      })).getOrThrow();
      assert.deepEqual((await Web.KeyFormat.encode(restored, binary)).getOrThrow(),
        (await Web.KeyFormat.encode(key, binary)).getOrThrow());
    }
  }
  failure(await Web.KeyFormat.decode("bad", "pem", { algorithm: "Ed25519", usages: ["verify"] }), "InvalidKey");
  failure(await Web.Signature.sign("", (await Web.Mac.generateKey()).getOrThrow()), "InvalidKey");
});

for (const algorithm of ["X25519", "ECDH"] as const) {
  test(algorithm + " produces the same shared secret for both peers", async () => {
    const alice = (await Web.KeyAgreement.generateKey(algorithm)).getOrThrow();
    const bob = (await Web.KeyAgreement.generateKey(algorithm)).getOrThrow();
    const secret = (await Web.KeyAgreement.derive(alice.privateKey, bob.publicKey)).getOrThrow();
    assert.equal(secret.length, 32);
    assert.deepEqual(secret, (await Web.KeyAgreement.derive(bob.privateKey, alice.publicKey)).getOrThrow());
    failure(await Web.KeyAgreement.derive(alice.publicKey, bob.privateKey), "InvalidKey");
  });
}

test("RFC 3394 section 4.1 AES key wrap", async () => {
  const wrapping = (await Web.KeyFormat.decode(Hex.decode("000102030405060708090a0b0c0d0e0f").getOrThrow(), "raw",
    { algorithm: "AES-KW", usages: ["wrapKey", "unwrapKey"] })).getOrThrow();
  const raw = Hex.decode("00112233445566778899aabbccddeeff").getOrThrow();
  const key = (await Web.Aead.key(raw, { extractable: true })).getOrThrow();
  const wrapped = (await Web.KeyWrap.wrap(key, wrapping)).getOrThrow();
  assert.equal(Hex.encode(wrapped), "1fa68b0a8112b447aef34bd8fb5a7b829d3e862371d2cfe5");
  const options = { algorithm: "AES-GCM", usages: ["decrypt"] } as const;
  const restored = (await Web.KeyWrap.unwrap(wrapped, wrapping, options)).getOrThrow();
  assert.equal(restored.extractable, false);
  const sealed = (await Web.Aead.encrypt("hello", key)).getOrThrow();
  assert.equal(new TextDecoder().decode((await Web.Aead.decrypt(sealed, restored)).getOrThrow()), "hello");
  wrapped[0]! ^= 1;
  failure(await Web.KeyWrap.unwrap(wrapped, wrapping, options), "UnwrapFailed");
});

test("RSA-OAEP wraps a secret key", async () => {
  const pair = (await Web.KeyWrap.generateKeyPair()).getOrThrow();
  const key = (await Web.Aead.generateKey({ extractable: true })).getOrThrow();
  const wrapped = (await Web.KeyWrap.wrap(key, pair.publicKey)).getOrThrow();
  const restored = (await Web.KeyWrap.unwrap(wrapped, pair.privateKey, {
    algorithm: "AES-GCM", usages: ["decrypt"],
  })).getOrThrow();
  const sealed = (await Web.Aead.encrypt("message", key)).getOrThrow();
  assert.equal(new TextDecoder().decode((await Web.Aead.decrypt(sealed, restored)).getOrThrow()), "message");
});

for (const algorithm of ["AES-CBC", "AES-CTR"] as const) {
  test(algorithm + " matches node:crypto", async () => {
    const key = (await Web.Cipher.generateKey(algorithm, { extractable: true })).getOrThrow();
    const raw = (await Web.KeyFormat.encode(key, "raw")).getOrThrow();
    const iv = crypto.getRandomValues(new Uint8Array(16));
    const cipher = createCipheriv(algorithm === "AES-CBC" ? "aes-256-cbc" : "aes-256-ctr", raw, iv);
    const bytes = (await Web.Cipher.encrypt("hello", key, { iv })).getOrThrow();
    assert.equal(Hex.encode(bytes), Buffer.concat([cipher.update("hello"), cipher.final()]).toString("hex"));
    assert.equal(new TextDecoder().decode((await Web.Cipher.decrypt(bytes, key, { iv })).getOrThrow()), "hello");
    failure(await Web.Cipher.encrypt("hello", key, { iv: iv.slice(1) }), "InvalidArgument");
  });
}

test("WebCrypto.get names the caller's operation in ProviderUnavailable", () => {
  const missing = WebCrypto.get({} as Crypto, "Token.sign");
  assertError(missing);
  assert.equal(missing.error.operation, "Token.sign");
  assert.equal(missing.error.reason._tag, "ProviderUnavailable");
  assert.equal(WebCrypto.get({} as Crypto).errorOrNull()?.operation, "WebCrypto.get");
});
