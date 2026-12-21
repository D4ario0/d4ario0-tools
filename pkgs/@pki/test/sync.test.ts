import { assertError } from "@d4ario0/stdx/Testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { createCipheriv, createHash, createHmac, pbkdf2Sync } from "node:crypto";
import { Hex, Redacted } from "@d4ario0/stdx";
import { isCryptoError } from "@d4ario0/stdx/Crypto";
// The synchronous hashing, HMAC, PBKDF2 and AES-CBC behind PKCS#8, PKCS#12, CMS and TSP.
import { aesCbc, hmac, pbkdf2, sha1, sha256, sha384, sha512, verify } from "../src/_internal/primitives.ts";

const key32 = new Uint8Array(32).map((_, i) => i);
const messages = ["", "abc", "café ☕", "x".repeat(1000)];

test("digests match node", () => {
  for (const [hasher, name] of [[sha1, "sha1"], [sha256, "sha256"], [sha384, "sha384"], [sha512, "sha512"]] as const) {
    for (const message of messages) assert.equal(Hex.encode(hasher(message)), createHash(name).update(message).digest("hex"), name);
  }
  assert.equal(sha256.outputLen, 32);
  assert.equal(sha512.blockLen, 128);
});

test("bytes and text hash the same way, and views hash only their visible range", () => {
  const bytes = new TextEncoder().encode("abc");
  assert.deepEqual(sha256(bytes), sha256("abc"));
  const padded = new Uint8Array([9, 9, ...bytes, 9]);
  assert.deepEqual(sha256(padded.subarray(2, 5)), sha256("abc"));
});

test("HMAC matches node and rejects forged or truncated tags", () => {
  for (const [hasher, name] of [[sha256, "sha256"], [sha512, "sha512"], [sha1, "sha1"]] as const) {
    for (const key of [new Uint8Array(0), key32, new Uint8Array(300).fill(7)]) {
      const tag = hmac(hasher, key, "message");
      assert.equal(Hex.encode(tag), createHmac(name, key).update("message").digest("hex"), name);
      assert.ok(verify(hasher, key, "message", tag));
    }
  }
  const tag = hmac(sha256, key32, "message");
  assert.ok(!verify(sha256, key32, "messagE", tag));
  assert.ok(!verify(sha256, key32, "message", tag.subarray(0, 31)));
  assert.ok(!verify(sha256, key32, "message", new Uint8Array(32)));
});

test("PBKDF2 matches node for SHA-1 and SHA-256, and accepts a Redacted password", () => {
  const salt = new Uint8Array([1, 2, 3, 4]);
  for (const [hasher, name] of [[sha256, "sha256"], [sha1, "sha1"]] as const) {
    const derived = pbkdf2(hasher, "pässword", { salt, iterations: 1000, length: 20 }).getOrThrow();
    assert.equal(Hex.encode(derived), pbkdf2Sync("pässword", salt, 1000, 20, name).toString("hex"));
    assert.deepEqual(pbkdf2(hasher, Redacted.make("pässword"), { salt, iterations: 1000, length: 20 }).getOrThrow(), derived);
  }
  const invalid = pbkdf2(sha256, "pw", { salt, iterations: 0 });
  assert.ok(!invalid.ok && isCryptoError(invalid.error));
  assert.equal(invalid.error.operation, "Kdf.pbkdf2");
  assert.equal(invalid.error.reason._tag, "InvalidArgument");
});

test("AES-CBC matches node, pads, refuses IV reuse and reports bad ciphertext as a value", () => {
  const key = key32.subarray(0, 16);
  const iv = new Uint8Array(16).fill(5);
  const cbc = aesCbc(key, iv).getOrThrow();
  for (const message of ["", "a", "sixteen bytes!!!", "café ☕ and more than one block of text"]) {
    const cipher = aesCbc(key, iv).getOrThrow();
    const encrypted = cipher.encrypt(message).getOrThrow();
    assert.equal(cipher.encrypt(message).errorOrNull()?.reason._tag, "InvalidArgument");
    const reference = createCipheriv("aes-128-cbc", key, iv);
    assert.equal(Hex.encode(encrypted), Buffer.concat([reference.update(message), reference.final()]).toString("hex"));
    assert.equal(new TextDecoder().decode(cbc.decrypt(encrypted).getOrThrow()), message);
  }
  assertError(cbc.decrypt(new Uint8Array(5)));
  assertError(cbc.decrypt(new Uint8Array(32)));
  for (const [result, reason] of [
    [aesCbc(new Uint8Array(8), iv), "InvalidKey"],
    [aesCbc(key32, new Uint8Array(8)), "InvalidArgument"],
  ] as const) {
    assert.ok(!result.ok);
    assert.equal(result.error.operation, "Legacy.Cipher.aesCbc");
    assert.equal(result.error.reason._tag, reason);
  }
});
