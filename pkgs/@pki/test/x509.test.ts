import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { test } from "vite-plus/test";
import { rootCertificates } from "node:tls";
import { isCryptoError } from "@d4ario0/stdx/Crypto";
import { X509 } from "@d4ario0/pki";

test("every Node root certificate parses and agrees with Node", () => {
  const seen = new Set<string>();
  for (const pem of rootCertificates) {
    const native = new X509Certificate(pem);
    const cert = X509.parse(pem).getOrThrow();
    assert.deepEqual(cert, X509.parse(new Uint8Array(native.raw)).getOrThrow());
    assert.equal(cert.serialNumber, BigInt("0x" + native.serialNumber).toString());
    assert.equal(cert.notBefore, Date.parse(native.validFrom) / 1000);
    assert.equal(cert.notAfter, Date.parse(native.validTo) / 1000);
    assert.deepEqual(Buffer.from(cert.spki), native.publicKey.export({ format: "der", type: "spki" }));
    assert.equal(cert.basicConstraints?.ca ?? false, native.ca);
    assert.deepEqual(cert.extendedKeyUsage ?? [], native.keyUsage ?? []);
    assert.deepEqual(cert.unhandledCritical, []);
    const type = native.publicKey.asymmetricKeyType!;
    seen.add(type);
    assert.ok(cert.publicKey, type);
    if (cert.publicKey.type === "RSA") {
      const jwk = native.publicKey.export({ format: "jwk" });
      assert.equal(Buffer.from(cert.publicKey.modulus).toString("base64url"), jwk.n);
      assert.equal(Buffer.from(cert.publicKey.exponent).toString("base64url"), jwk.e);
    }
  }
  assert.deepEqual([...seen].sort(), ["ec", "rsa"]);
});

test("every self-signed Node root verifies", async () => {
  let verified = 0;
  for (const pem of rootCertificates) {
    const cert = X509.parse(pem).getOrThrow();
    if (!Buffer.from(cert.issuerDer).equals(Buffer.from(cert.subjectDer))) continue;
    const result = await X509.verify(cert, cert, { allowSha1: true });
    if (!result.ok && result.error.reason._tag === "UnsupportedAlgorithm") continue;
    assert.equal(result.getOrThrow(), new X509Certificate(pem).verify(new X509Certificate(pem).publicKey), cert.subject);
    verified++;
  }
  assert.ok(verified > 100, String(verified));
});

// Small synthetic structures isolate parsing from signature verification.
function tlv(tag: number, ...values: Buffer[]) {
  const value = Buffer.concat(values);
  assert.ok(value.length < 256);
  const length = value.length < 128 ? [value.length] : [0x81, value.length];
  return Buffer.concat([Buffer.from([tag, ...length]), value]);
}

const seq = (...values: Buffer[]) => tlv(0x30, ...values);
const hex = (value: string) => Buffer.from(value, "hex");
const algorithm = seq(hex("06032b6570")); // Ed25519
const name = seq(tlv(0x31, seq(hex("0603550403"), tlv(12, Buffer.from("Test, Co")))));
const usage = (bits: string) => seq(hex("0603551d0f0101ff"), tlv(4, tlv(3, hex(bits))));
const exts = (...items: Buffer[]) => tlv(0xa3, seq(...items));

function certificate(extra?: Buffer, from = "500101000000Z", to = "20501231235959Z") {
  const validity = seq(tlv(23, Buffer.from(from)), tlv(24, Buffer.from(to)));
  const spki = seq(algorithm, tlv(3, Buffer.alloc(33)));
  const tbs = seq(...(extra ? [hex("a003020102")] : []), hex("020101"), algorithm, name,
    validity, name, spki, ...(extra ? [extra] : []));
  return seq(tbs, algorithm, hex("03020001"));
}

test("names, time formats and document signing usage", () => {
  const v1 = X509.parse(certificate()).getOrThrow();
  assert.equal(v1.version, 1);
  assert.equal(v1.issuer, "CN=Test\\, Co");
  assert.equal(v1.subject, v1.issuer);
  assert.equal(v1.notBefore, Date.UTC(1950, 0, 1) / 1000);
  assert.equal(v1.notAfter, Date.UTC(2050, 11, 31, 23, 59, 59) / 1000);
  assert.equal(v1.keyUsage, undefined);
  assert.equal(v1.canSign, true);
  const signing = X509.parse(certificate(exts(usage("06c0")), "490101000000Z")).getOrThrow();
  assert.equal(signing.version, 3);
  assert.equal(signing.notBefore, Date.UTC(2049, 0, 1) / 1000);
  assert.deepEqual(signing.keyUsage, ["digitalSignature", "nonRepudiation"]);
  assert.equal(signing.canSign, true);
  const encryption = X509.parse(certificate(exts(usage("0520")))).getOrThrow();
  assert.equal(encryption.subject, signing.subject);
  assert.deepEqual(encryption.keyUsage, ["keyEncipherment"]);
  assert.equal(encryption.canSign, false);
});

test("invalid envelopes, fields, time ranges and extensions produce typed errors", () => {
  const valid = certificate();
  const invalid = [
    "", "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----",
    rootCertificates[0] + "\n" + rootCertificates[0], hex("3000"), seq(seq(), algorithm, hex("03020001")),
    certificate(undefined, "230229000000Z"), certificate(undefined, "240229240000Z"),
    certificate(undefined, "240229000000Z", "20240101000000Z"),
    certificate(exts(usage("0780"), usage("0520"))), certificate(exts(usage("0000"))),
    certificate(exts(usage("0080"))), certificate(exts(usage("060040"))), certificate(exts()),
    certificate(hex("810108")), certificate(hex("a400")), Buffer.concat([valid, Buffer.of(0)]),
    ...Array.from(valid, (_, i) => valid.subarray(0, i)),
  ];
  for (const input of invalid) {
    const parsed = X509.parse(input);
    assert.ok(!parsed.ok && isCryptoError(parsed.error));
    assert.equal(parsed.error.reason._tag, "InvalidCertificate");
  }
});
