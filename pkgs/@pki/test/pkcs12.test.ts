import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { X509Certificate, createPrivateKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pkcs12 } from "@d4ario0/pki";
import { KeyFormat, Signature } from "@d4ario0/stdx/crypto";

const fixture = (name: string) =>
  readFileSync(new URL(`../test/fixtures/${name}.p12`, import.meta.url));
const now = Date.UTC(2027, 0, 1) / 1000;

for (const name of ["aes256-sha256", "aes128-sha1", "3des-sha1", "legacy-rc2-3des"]) {
  test("PKCS#12 authenticated key and certificate import " + name, () => {
    const file = fixture(name);
    const { keys, certificates } = Pkcs12.parse(file, "secret").getOrThrow();
    assert.equal(keys.length, 1);
    assert.equal(certificates.length, 1);
    const key = createPrivateKey({ key: Buffer.from(keys[0].value), format: "der", type: "pkcs8" });
    assert.ok(new X509Certificate(certificates[0].value).checkPrivateKey(key));
    assert.equal(Pkcs12.parse(file, "wrong").errorOrNull()?.reason._tag, "IntegrityFailed");
    file[Math.floor(file.length / 2)] ^= 1;
    assert.equal(Pkcs12.parse(file, "secret").errorOrNull()?.reason._tag, "IntegrityFailed");
  });
}

for (const name of ["signer/aes256", "signer/legacy"]) {
  test("RSA signer works with Web Crypto and the certificate public key " + name, async () => {
    const file = fixture(name);
    const signer = Pkcs12.identity(file, "secret", now).getOrThrow();
    const cert = new X509Certificate(signer.certificateDer);
    assert.equal(signer.serialNumber, BigInt("0x" + cert.serialNumber).toString());
    assert.equal(signer.publicKey.type, "RSA");
    assert.equal(signer.publicKey.type === "RSA" && Buffer.from(signer.publicKey.modulus).toString("base64url"),
      cert.publicKey.export({ format: "jwk" }).n);
    const key = (await KeyFormat.decode(signer.privateKeyPkcs8, "pkcs8", {
      algorithm: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, usages: ["sign"],
    })).getOrThrow();
    const signature = (await Signature.sign("invoice", key)).getOrThrow();
    assert.ok(verify("sha256", Buffer.from("invoice"), cert.publicKey, signature));
    for (const time of [signer.notBefore - 1, signer.notAfter + 1])
      assert.equal(Pkcs12.identity(file, "secret", time).errorOrNull()?.reason._tag, "InvalidCertificate");
  });
}

test("PKCS#12 refuses malformed, unsupported and excessive-cost inputs", () => {
  const extra = Buffer.concat([fixture("3des-sha1"), Buffer.of(0)]);
  assert.equal(Pkcs12.parse(extra, "secret").errorOrNull()?.reason._tag, "InvalidArgument");
  assert.equal(Pkcs12.parse(new Uint8Array(), "").errorOrNull()?.reason._tag, "InvalidArgument");
  assert.equal(Pkcs12.parse(fixture("signer/pbmac1"), "secret").errorOrNull()?.reason._tag, "UnsupportedAlgorithm");
  assert.equal(Pkcs12.parse(fixture("signer/excessive-iterations"), "secret").errorOrNull()?.reason._tag, "InvalidArgument");
  assert.equal(Pkcs12.identity(fixture("3des-sha1"), "secret", NaN).errorOrNull()?.reason._tag, "InvalidArgument");
});
