import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { test } from "vite-plus/test";
import { Redacted, isPanic } from "@d4ario0/stdx";
import { Key, Pkcs12 } from "@d4ario0/pki";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../test/fixtures/${name}.p12`, import.meta.url)));
const now = Date.UTC(2027, 0, 1) / 1000;

test("Pkcs12.parse and identity accept a Redacted password", () => {
  const file = fixture("aes256-sha256");
  const plain = Pkcs12.parse(file, "secret").getOrThrow();
  const wrapped = Pkcs12.parse(file, Redacted.make("secret")).getOrThrow();
  assert.deepEqual(wrapped, plain);
  assert.equal(Pkcs12.parse(file, Redacted.make("wrong")).errorOrNull()?.reason._tag, "IntegrityFailed");
  const signer = fixture("signer/aes256");
  assert.deepEqual(Pkcs12.identity(signer, Redacted.make("secret"), now).getOrThrow(), Pkcs12.identity(signer, "secret", now).getOrThrow());
});


test("Key.encryptPkcs8 and readPrivate accept a Redacted password", async () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const key = Key.readPrivate(new Uint8Array(privateKey.export({ type: "pkcs8", format: "der" }))).getOrThrow();
  const password = Redacted.make("pässword");
  const encrypted = Key.encryptPkcs8(key, password, { iterations: 1000 }).getOrThrow();
  assert.deepEqual(Key.readPrivate(encrypted, { password }).getOrThrow(), key);
  assert.deepEqual(Key.readPrivate(encrypted, { password: "pässword" }).getOrThrow(), key);
  const asyncEncrypted = (await Key.encryptPkcs8Async(key, password, { iterations: 1000 })).getOrThrow();
  assert.deepEqual(Key.readPrivate(asyncEncrypted, { password }).getOrThrow(), key);
});

test("a wiped password is a defect, not a wrong password", () => {
  const key = Key.readPrivate(new Uint8Array(generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "der" }))).getOrThrow();
  const password = Redacted.make("x");
  Redacted.wipe(password);
  assert.throws(() => Key.encryptPkcs8(key, password, { iterations: 1000 }), isPanic);
});
