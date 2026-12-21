import assert from "node:assert/strict";
import { X509Certificate, generateKeyPairSync } from "node:crypto";
import { rootCertificates } from "node:tls";
import { test } from "vite-plus/test";
import { Pem } from "@d4ario0/pki";

const failure = (text: string) => Pem.decodeAll(text).errorOrNull();

test("encode matches Node's PEM output for certificates and keys", () => {
  for (const pem of rootCertificates.slice(0, 20)) {
    const der = new X509Certificate(pem).raw;
    assert.equal(Pem.encode("CERTIFICATE", der).getOrThrow(), new X509Certificate(der).toString());
    assert.deepEqual(Buffer.from(Pem.decode(pem, "CERTIFICATE").getOrThrow()), der);
  }
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  assert.equal(Pem.encode("PUBLIC KEY", spki).getOrThrow(), publicKey.export({ type: "spki", format: "pem" }));
  const pkcs8 = privateKey.export({ type: "pkcs8", format: "der" });
  assert.equal(Pem.encode("PRIVATE KEY", pkcs8).getOrThrow(), privateKey.export({ type: "pkcs8", format: "pem" }));
});

test("round trips any length with 64-character lines", () => {
  for (const size of [0, 1, 47, 48, 49, 96, 1000]) {
    const bytes = Uint8Array.from({ length: size }, (_, i) => i * 31);
    const text = Pem.encode("TEST DATA", bytes).getOrThrow();
    assert.ok(text.split("\n").every(line => line.length <= 64 || line.startsWith("-----")));
    assert.ok(text.endsWith("-----END TEST DATA-----\n"));
    assert.deepEqual(Pem.decode(text, "TEST DATA").getOrThrow(), bytes);
  }
});

test("bundles keep order, and surrounding text and CRLF are accepted", () => {
  const bundle = "Subject: example\n  explanatory text\n" + rootCertificates.slice(0, 3).join("\r\n") + "\ntrailer\n";
  const blocks = Pem.decodeAll(bundle).getOrThrow();
  assert.deepEqual(blocks.map(block => block.label), ["CERTIFICATE", "CERTIFICATE", "CERTIFICATE"]);
  assert.deepEqual(blocks.map(block => Buffer.from(block.bytes)), rootCertificates.slice(0, 3).map(pem => new X509Certificate(pem).raw));
  assert.deepEqual(Pem.decodeAll("no blocks here").getOrThrow(), []);
  // Indented lines and wrapped whitespace inside the body are tolerated.
  const indented = Pem.encode("X", Uint8Array.of(1, 2, 3, 4)).getOrThrow().replace("AQIDBA==", "  AQID BA==\t");
  assert.deepEqual(Pem.decode(indented, "X").getOrThrow(), Uint8Array.of(1, 2, 3, 4));
});

test("decode selects one block by label", () => {
  const key = Pem.encode("PRIVATE KEY", Uint8Array.of(1)).getOrThrow();
  const cert = Pem.encode("CERTIFICATE", Uint8Array.of(2)).getOrThrow();
  assert.deepEqual(Pem.decode(key + cert, "CERTIFICATE").getOrThrow(), Uint8Array.of(2));
  assert.match(Pem.decode(key, "CERTIFICATE").errorOrNull()?.message ?? "", /found 0/);
  assert.match(Pem.decode(cert + cert, "CERTIFICATE").errorOrNull()?.message ?? "", /found 2/);
});

test("malformed text gives InvalidPem with the line number", () => {
  const body = "AQID";
  for (const [text, line] of [
    ["-----END X-----", 1],
    [`-----BEGIN X-----\n${body}\n-----BEGIN Y-----`, 3],
    [`-----BEGIN X-----\n${body}\n-----END Y-----`, 3],
    [`text\n-----BEGIN X-----\n${body}`, 2],
    ["-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nAQID\n-----END RSA PRIVATE KEY-----", 2],
    [`-----BEGIN X-----\nAQ!D\n-----END X-----`, 2],
    [`-----BEGIN X-----\nabc\n-----END X-----`, 1],
    ["-----BEGIN A--B-----\n-----END A--B-----", 1],
    ["-----BEGIN -----\n-----END -----", 1],
  ] as const) {
    const error = failure(text);
    assert.equal(error?._tag, "Pem.InvalidPem", text);
    assert.equal(error?.line, line, text);
  }
  assert.ok(failure("x".repeat(16 * 1024 * 1024 + 1)));
  for (const label of ["", "-X", "A--B", "A  B", "X\n"])
    assert.equal(Pem.encode(label, new Uint8Array()).errorOrNull()?._tag, "Pem.InvalidPem", label);
});
