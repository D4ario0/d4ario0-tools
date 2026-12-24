import { assertError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { readFileSync } from "node:fs";
import { Key, Pkcs12, X509 } from "@d4ario0/pki";
import { createHash } from "node:crypto";

const fixture = (name: string) =>
  readFileSync(new URL(`../test/fixtures/${name}.p12`, import.meta.url));

for (const name of ["aes128-sha1", "aes256-sha256", "signer/aes256", "3des-sha1", "legacy-rc2-3des", "signer/legacy"]) {
  test("PFX bags match the synthetic fixture fingerprints for " + name, () => {
    const input = fixture(name);
    const original = Buffer.from(input);
    const password = "secret";
    const { keys, certificates } = Pkcs12.parse(input, password).getOrThrow();
    assert.deepEqual(input, original);
    // SHA-256 of the decoded bags. The signer/ values come from OpenSSL's own export of the same file,
    // after test/fixtures/signer.ts made the keys and certificates.
    const expected = name.startsWith("signer/") ? [
      "ed1cb3eb81494a847395b021df98a5b75cca2631bebfa12ed03ffc792e2be1cf",
      "d5431ff1edea412ccba821655030ae17ddcbc04d243e3848c47011da1c99b909",
      "7af56fdb1ab6c81120b3638b933be063ab70c16d760842ff1369034bfe10370b",
    ] : [
      "64a72541d724e2a04d8c43aa16833127cf1aae04eafc3c5fdbca2a5bbb73b8e1",
      "98d8059322109780c83ba79a328497078e26e0f4da092a0317e33dc3e29cc1b5",
    ];
    assert.equal(keys.length, 1);
    assert.deepEqual([...keys, ...certificates].map(bag => createHash("sha256").update(bag.value).digest("hex")), expected);
    assert.equal(keys[0].localKeyId?.length, 20);
    const key = Key.readPrivate(keys[0].value).getOrThrow().publicKey;
    const matches = certificates.filter(bag => {
      const cert = X509.parse(bag.value).getOrThrow();
      return cert.publicKey && Key.matches(cert.publicKey, key);
    });
    assert.equal(matches.length, 1);
    assert.deepEqual(matches[0].localKeyId, keys[0].localKeyId);
    if (name === "signer/aes256") {
      assert.equal(keys[0].friendlyName, "Signing Key");
      assert.equal(matches[0].friendlyName, keys[0].friendlyName);
      assert.equal(certificates.length, 2);
    }
    assert.equal(Pkcs12.parse(input, "wrong").errorOrNull()?.reason._tag, "IntegrityFailed");
    input[Math.floor(input.length / 2)] ^= 1;
    assert.equal(Pkcs12.parse(input, password).errorOrNull()?.reason._tag, "IntegrityFailed");
  });
}

test("portable PFX rejects excessive iterations, trailing bytes and unsupported encryption", () => {
  assert.equal(Pkcs12.parse(fixture("signer/excessive-iterations"), "secret").errorOrNull()?.reason._tag, "InvalidArgument");
  assert.equal(Pkcs12.parse(Buffer.concat([fixture("aes128-sha1"), Buffer.of(0)]), "secret")
    .errorOrNull()?.reason._tag, "InvalidArgument");
  assert.equal(Pkcs12.parse(fixture("signer/pbmac1"), "secret").errorOrNull()?.reason._tag, "UnsupportedAlgorithm");
  assert.equal(Pkcs12.parse(fixture("3des-sha1"), "incorrect").errorOrNull()?.reason._tag, "IntegrityFailed");
});

test("identity matches all signer fields and enforces inclusive UTC bounds", () => {
  const file = fixture("signer/aes256");
  const now = 1_800_000_000;
  const expected = Pkcs12.identity(file, "secret", now).getOrThrow();
  assert.equal(expected.issuerName, String.raw`CN=Modus Test CA,OU=Fixtures,O=Modus Test\, Inc.,C=US`);
  assert.equal(expected.serialNumber, "697904064409704021622991608207877247642600488528");
  assert.equal(expected.notBefore, 1767225600);
  assert.equal(expected.notAfter, 4922899200);
  const bags = Pkcs12.parse(file, "secret").getOrThrow();
  const reversed = { ...bags, certificates: [...bags.certificates].reverse() };
  for (const time of [expected.notBefore, expected.notAfter]) {
    const id = Pkcs12.selectIdentity(reversed, time).getOrThrow();
    assert.deepEqual(id, expected);
    id.privateKeyPkcs8.fill(0);
    assert.deepEqual(bags.keys[0].value, expected.privateKeyPkcs8);
  }
  for (const time of [expected.notBefore - 1, expected.notAfter + 1])
    assert.equal(Pkcs12.selectIdentity(bags, time).errorOrNull()?.reason._tag, "InvalidCertificate");
  assert.equal(Pkcs12.identity(file, "secret", NaN).errorOrNull()?.reason._tag, "InvalidArgument");
  assert.equal(Pkcs12.identity(file, "wrong", now).errorOrNull()?.reason._tag, "IntegrityFailed");
});

test("selectIdentity rejects missing keys, encryption-only usage and ambiguous signers", () => {
  const now = 1_800_000_000;
  const a = Pkcs12.parse(fixture("signer/aes256"), "secret").getOrThrow();
  const b = Pkcs12.parse(fixture("aes256-sha256"), "secret").getOrThrow();
  assert.equal(Pkcs12.selectIdentity({ keys: [], certificates: a.certificates }, now)
    .errorOrNull()?.reason._tag, "InvalidKey");
  assertError(Pkcs12.selectIdentity({ keys: a.keys, certificates: b.certificates }, now));
  const ambiguous = Pkcs12.selectIdentity({
    keys: [...a.keys, ...b.keys], certificates: [...b.certificates, ...a.certificates],
  }, now);
  assert.match(ambiguous.errorOrNull()?.message ?? "", /Ambiguous/);
  // Change the synthetic leaf's KeyUsage to keyEncipherment only.
  const der = Buffer.from(b.certificates[0].value);
  const usage = der.indexOf(Buffer.from("030206c0", "hex"));
  assert.ok(usage >= 0);
  der.set([5, 0x20], usage + 2);
  assert.equal(X509.parse(der).getOrThrow().canSign, false);
  assertError(Pkcs12.selectIdentity({ keys: b.keys, certificates: [{ value: der }] }, now));
});

test("portable RC2 + 3DES selects the same signing identity as modern AES", () => {
  const now = 1_800_000_000;
  const legacy = Pkcs12.identity(fixture("signer/legacy"), "secret", now).getOrThrow();
  assert.deepEqual(legacy, Pkcs12.identity(fixture("signer/aes256"), "secret", now).getOrThrow());
});
