import { assertError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { createCipheriv } from "node:crypto";
import { test } from "vite-plus/test";
import { Hex } from "@d4ario0/stdx/encoding";
import * as Cipher from "../src/_internal/cipher.ts";

const hex = (text: string) => new Uint8Array(Buffer.from(text, "hex"));
const zero = "0000000000000000";

test("RC2 matches all eight RFC 2268 section 5 vectors", () => {
  const key128 = "88bca90e90875a7f0f79c384627bafb2";
  for (const [key, effectiveKeyBits, plaintext, first] of [
    [zero, 63, zero, "ebb773f993278eff"],
    ["ffffffffffffffff", 64, "ffffffffffffffff", "278b27e42e2f0d49"],
    ["3000000000000000", 64, "1000000000000001", "30649edf9be7d2c2"],
    ["88", 64, zero, "61a8a244adacccf0"],
    ["88bca90e90875a", 64, zero, "6ccf4308974c267f"],
    [key128, 64, zero, "1a807d272bbe5db1"],
    [key128, 128, zero, "2269552ab0f85ca6"],
    [key128 + "16f80a6f85920584c42fceb0be255daf1e", 129, zero, "5b78d3a43dfff1f1"],
  ] as const) {
    const box = Cipher.rc2Cbc(hex(key), hex(zero), { effectiveKeyBits }).getOrThrow();
    const encrypted = box.encrypt(hex(plaintext)).getOrThrow();
    // A zero IV makes the first CBC block equal to the RFC block vector.
    assert.equal(Hex.encode(encrypted.subarray(0, 8)), first);
    assert.equal(Hex.encode(box.decrypt(encrypted).getOrThrow()), plaintext);
  }
});

test("RC2-CBC matches OpenSSL legacy provider for 40 and 128 bits", () => {
  for (const [key, ciphertext] of [
    ["0001020304", "d7b921c90c12112eae9fa51d2e8f4f48612ee7ca8eb9d3ad"],
    ["000102030405060708090a0b0c0d0e0f", "3f4ad13d66e853ae0f1ebd98c38b74f51c71898a5c431bc2"],
  ]) {
    const box = Cipher.rc2Cbc(hex(key), hex("1020304050607080")).getOrThrow();
    assert.equal(Hex.encode(box.encrypt("portable crypto ☕").getOrThrow()), ciphertext);
    assert.equal(new TextDecoder().decode(box.decrypt(hex(ciphertext)).getOrThrow()), "portable crypto ☕");
  }
});

test("two- and three-key 3DES match native CBC across block boundaries", () => {
  for (const size of [16, 24]) {
    const key = Uint8Array.from({ length: size }, (_, i) => i * 7 + 3);
    for (const length of [0, 1, 7, 8, 9, 15, 16, 37, 513]) {
      const iv = Uint8Array.from({ length: 8 }, (_, i) => length + i);
      const data = Uint8Array.from({ length: length + 2 }, (_, i) => i * 33).subarray(1, length + 1);
      const cipher = createCipheriv(size === 16 ? "des-ede-cbc" : "des-ede3-cbc", key, iv);
      const expected = Buffer.concat([cipher.update(data), cipher.final()]);
      const box = Cipher.tripleDesCbc(key, iv).getOrThrow();
      assert.deepEqual(Buffer.from(box.encrypt(data).getOrThrow()), expected);
      assert.deepEqual(box.decrypt(expected).getOrThrow(), data);
    }
  }
});

test("legacy CBC rejects bad parameters, reuse and all malformed padding bytes as Results", () => {
  const iv = new Uint8Array(8);
  const key = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
  assertError(Cipher.rc2Cbc(new Uint8Array(129), iv));
  assertError(Cipher.tripleDesCbc(new Uint8Array(8), iv));
  for (const effectiveKeyBits of [0, -1, 3.5, 1025, NaN])
    assert.equal(Cipher.rc2Cbc(key, iv, { effectiveKeyBits }).errorOrNull()?.reason._tag, "InvalidArgument");
  for (const make of [Cipher.rc2Cbc, Cipher.tripleDesCbc]) {
    assert.equal(make(new Uint8Array(), iv).errorOrNull()?.reason._tag, "InvalidKey");
    assert.equal(make(key, iv.subarray(1)).errorOrNull()?.reason._tag, "InvalidArgument");
    const box = make(key, iv).getOrThrow();
    const input = hex("1234567890abcdef");
    const encrypted = box.encrypt(input).getOrThrow();
    assertError(box.encrypt(input));
    assertError(box.decrypt(new Uint8Array()));
    assertError(box.decrypt(encrypted.subarray(1)));
    for (let i = 0; i < 8; i++) {
      const bad = encrypted.slice();
      bad[i] ^= 8; // Flip one byte of the full final padding block to zero.
      assert.equal(box.decrypt(bad).errorOrNull()?.reason._tag, "InvalidArgument");
    }
    const copy = encrypted.slice();
    assert.deepEqual(box.decrypt(encrypted).getOrThrow(), input);
    assert.deepEqual(box.decrypt(encrypted).getOrThrow(), input);
    assert.deepEqual(encrypted, copy);
    assert.equal(Hex.encode(input), "1234567890abcdef");
    assert.equal(Hex.encode(key), "0102030405060708090a0b0c0d0e0f10");
    assert.equal(Hex.encode(iv), zero);
  }
});
