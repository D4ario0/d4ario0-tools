import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vite-plus/test";
import { Chain, Cms, Key, Pem, X509 } from "@d4ario0/pki";

const dir = mkdtempSync(join(tmpdir(), "pki-cms-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const ssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
const fails = (...args: string[]) => assert.notEqual(spawnSync("openssl", args, { cwd: dir }).status, 0, args.join(" "));
const bytes = (file: string) => new Uint8Array(readFileSync(join(dir, file)));
const pem = (file: string, label: string, der: Uint8Array) => writeFileSync(join(dir, file), Pem.encode(label, der).getOrThrow());
const now = Math.floor(Date.now() / 1000) - 60, day = 86400;
const reason = async (result: unknown) => ((await result) as { error?: { reason?: unknown } }).error?.reason;

// Synthetic PKI made in TypeScript: root -> intermediate -> RSA, RSA-PSS, EC and Ed25519 signers.
const rootKey = (await Key.generate({ type: "EC", curve: "P-256" })).getOrThrow();
const root = X509.parse((await X509.create({ subject: [{ type: "CN", value: "CMS Root" }], notBefore: now, notAfter: now + 30 * day,
  basicConstraints: { ca: true }, keyUsage: ["keyCertSign", "cRLSign"] }, { key: rootKey })).getOrThrow()).getOrThrow();
const subKey = (await Key.generate({ type: "Ed25519" })).getOrThrow();
const sub = X509.parse((await X509.create({ subject: [{ type: "CN", value: "CMS Issuing CA" }], publicKey: subKey.publicKey,
  notBefore: now, notAfter: now + 20 * day, basicConstraints: { ca: true, pathLength: 0 }, keyUsage: ["keyCertSign"] },
{ key: rootKey, certificate: root })).getOrThrow()).getOrThrow();
const rsa = (await Key.generate({ type: "RSA", bits: 2048 })).getOrThrow();
const keys: Record<string, Key.PrivateKey> = {
  rsa, pss: { ...rsa, publicKey: { ...rsa.publicKey, type: "RSA-PSS" } as Key.PublicKey },
  ec: (await Key.generate({ type: "EC", curve: "P-384" })).getOrThrow(),
  ed: (await Key.generate({ type: "Ed25519" })).getOrThrow(),
};
const certs: Record<string, X509.Certificate> = {};
for (const [id, key] of Object.entries(keys)) {
  certs[id] = X509.parse((await X509.create({ subject: [{ type: "CN", value: "Signer " + id }], publicKey: key.publicKey,
    notBefore: now, notAfter: now + 10 * day, keyUsage: ["digitalSignature", "nonRepudiation"],
    extendedKeyUsage: [X509.Purpose.emailProtection] }, { key: subKey, certificate: sub })).getOrThrow()).getOrThrow();
  pem(id + ".pem", "CERTIFICATE", certs[id].der);
  pem(id + ".key", "PRIVATE KEY", Key.toPkcs8(key).getOrThrow());
}
pem("root.pem", "CERTIFICATE", root.der);
pem("sub.pem", "CERTIFICATE", sub.der);
const document = "Modus CMS test document\n";
writeFileSync(join(dir, "doc.txt"), document);
const trust = (cert: X509.Certificate, intermediates: readonly X509.Certificate[]) =>
  Chain.validate(cert, { trustAnchors: [root], intermediates });

for (const id of ["rsa", "pss", "ec", "ed"]) {
  test("verifies OpenSSL " + id + " signatures: detached, attached, streamed BER and CAdES", async () => {
    const base = ["cms", "-sign", "-binary", "-in", "doc.txt", "-signer", id + ".pem", "-inkey", id + ".key",
      "-certfile", "sub.pem", "-outform", "DER", ...(id === "pss" ? ["-keyopt", "rsa_padding_mode:pss"] : []),
      // OpenSSL has no default Ed25519 digest in CMS. RFC 8419 requires SHA-512.
      ...(id === "ed" ? ["-md", "sha512"] : [])];
    ssl(...base, "-out", "detached.p7s");
    // OpenSSL 3.5 fails to stream RSA-PSS ("illegal zero content"), so that one is definite-length.
    ssl(...base, "-nodetach", ...(id === "pss" ? [] : ["-stream"]), "-out", "attached.p7m");
    ssl(...base, "-cades", "-out", "cades.p7s");
    const detached = Cms.parse(bytes("detached.p7s")).getOrThrow();
    assert.equal(detached.content, undefined);
    const [signer] = (await Cms.verify(detached, { content: document })).getOrThrow();
    assert.deepEqual(signer.certificate.der, certs[id].der);
    assert.ok(Math.abs(signer.signingTime! - Date.now() / 1000) < 300);
    assert.equal((await trust(signer.certificate, detached.certificates)).getOrThrow().length, 3);

    const attached = Cms.parse(bytes("attached.p7m")).getOrThrow();
    assert.equal(new TextDecoder().decode(attached.content), document);
    assert.ok((await Cms.verify(attached)).ok);

    const cades = Cms.parse(bytes("cades.p7s")).getOrThrow();
    assert.ok((await Cms.verify(cades, { content: document, cades: true })).ok);
    assert.equal(await reason(Cms.verify(detached, { content: document, cades: true })), "SigningCertificate");
    assert.equal(await reason(Cms.verify(detached, { content: document + "x" })), "Digest");
    assert.equal(await reason(Cms.verify(detached)), "InvalidArgument");
    assert.equal(await reason(Cms.verify(attached, { content: document })), "InvalidArgument");
    const forged = { ...detached, signers: [{ ...detached.signers[0], signature: detached.signers[0].signature.map((b, i) => i === 10 ? b ^ 1 : b) }] };
    assert.equal(await reason(Cms.verify(forged, { content: document })), "Signature");
    assert.equal(await reason(Cms.verify({ ...detached, certificates: [] }, { content: document })), "CertificateNotFound");
    assert.ok((await Cms.verify({ ...detached, certificates: [] }, { content: document, certificates: [certs[id]] })).ok);
  });
}

test("verifies OpenSSL signatures without signed attributes", async () => {
  ssl("cms", "-sign", "-binary", "-noattr", "-in", "doc.txt", "-signer", "ec.pem", "-inkey", "ec.key", "-outform", "DER", "-out", "noattr.p7s");
  const signed = Cms.parse(bytes("noattr.p7s")).getOrThrow();
  assert.equal(signed.signers[0].signedAttributes, undefined);
  assert.ok((await Cms.verify(signed, { content: document })).ok);
  assert.equal(await reason(Cms.verify(signed, { content: "other" })), "Signature");
  assert.equal(await reason(Cms.verify(signed, { content: document, cades: true })), "Unsupported");
});

test("OpenSSL verifies our detached, attached and multi-signer CAdES signatures", async () => {
  for (const id of ["rsa", "pss", "ec", "ed"]) {
    const p7s = (await Cms.sign(document, { key: keys[id], certificate: certs[id] }, { detached: true, certificates: [sub] })).getOrThrow();
    writeFileSync(join(dir, id + "-ours.p7s"), p7s);
    const verify = ["cms", "-verify", "-binary", "-inform", "DER", "-in", id + "-ours.p7s", "-CAfile", "root.pem",
      "-purpose", "any", "-cades", "-out", "/dev/null"];
    ssl(...verify, "-content", "doc.txt");
    writeFileSync(join(dir, "other.txt"), "tampered");
    fails(...verify, "-content", "other.txt");
    const signer = Cms.parse(p7s).getOrThrow().signers[0];
    assert.ok(signer.attributes.has("1.2.840.113549.1.9.16.2.47"));
  }
  const both = (await Cms.sign(new TextEncoder().encode(document), [
    { key: keys.ec, certificate: certs.ec }, { key: keys.ed, certificate: certs.ed },
  ], { certificates: [sub], signingTime: now })).getOrThrow();
  writeFileSync(join(dir, "both.p7m"), both);
  const out = ssl("cms", "-verify", "-binary", "-inform", "DER", "-in", "both.p7m", "-CAfile", "root.pem", "-purpose", "any").toString();
  assert.equal(out, document);
  const parsed = Cms.parse(both).getOrThrow();
  const signers = (await Cms.verify(parsed)).getOrThrow();
  assert.deepEqual(signers.map(s => s.signingTime), [now, now]);
  assert.equal(parsed.certificates.length, 3);
  // Flipping one byte of the encapsulated content breaks OpenSSL and us.
  const tampered = new Uint8Array(both);
  tampered[Buffer.from(both).indexOf("Modus CMS")] ^= 1;
  writeFileSync(join(dir, "tampered.p7m"), tampered);
  fails("cms", "-verify", "-binary", "-inform", "DER", "-in", "tampered.p7m", "-CAfile", "root.pem", "-purpose", "any");
  assert.equal(await reason(Cms.verify(Cms.parse(tampered).getOrThrow())), "Digest");
});

test("sign rejects mismatched keys, CA-only certificates and invalid options", async () => {
  assert.equal(await reason(Cms.sign(document, { key: keys.ec, certificate: certs.ed })), "InvalidKey");
  assert.equal(await reason(Cms.sign(document, { key: subKey, certificate: sub })), "InvalidKey");
  assert.equal(await reason(Cms.sign(document, [])), "InvalidArgument");
  assert.equal(await reason(Cms.sign(document, { key: keys.ec, certificate: certs.ec }, { signingTime: 1.5 })), "InvalidArgument");
  const x = (await Key.generate({ type: "X25519" })).getOrThrow();
  assert.equal(await reason(Cms.sign(document, { key: x, certificate: { ...certs.ec, publicKey: x.publicKey } })), "Unsupported");
  const noTime = Cms.parse((await Cms.sign(document, { key: keys.ec, certificate: certs.ec }, { signingTime: false })).getOrThrow()).getOrThrow();
  assert.equal(noTime.signers[0].signingTime, undefined);
});

test("p7b bundles interoperate with openssl crl2pkcs7 and pkcs7", () => {
  writeFileSync(join(dir, "chain.pem"), [certs.rsa, sub, root].map(c => Pem.encode("CERTIFICATE", c.der).getOrThrow()).join(""));
  ssl("crl2pkcs7", "-nocrl", "-certfile", "chain.pem", "-out", "chain.p7b");
  const read = Cms.parse(readFileSync(join(dir, "chain.p7b"), "utf8")).getOrThrow();
  assert.deepEqual(read.certificates.map(c => c.subject), ["CN=Signer rsa", "CN=CMS Issuing CA", "CN=CMS Root"]);
  assert.equal(read.signers.length, 0);

  const ours = Cms.bundle([certs.rsa, sub, root, sub]).getOrThrow();
  writeFileSync(join(dir, "ours.p7b"), ours);
  const printed = ssl("pkcs7", "-inform", "DER", "-in", "ours.p7b", "-print_certs").toString();
  assert.equal(printed.match(/BEGIN CERTIFICATE/g)?.length, 3);
  assert.equal(Cms.parse(ours).getOrThrow().certificates.length, 3);
  assert.equal(Cms.bundle([]).errorOrNull()?.reason, "InvalidArgument");
});

test("parse rejects malformed and unrelated input", () => {
  const ours = Cms.bundle([root]).getOrThrow();
  assert.equal(Cms.parse(ours.subarray(0, -1)).errorOrNull()?.reason, "Malformed");
  assert.equal(Cms.parse(root.der).errorOrNull()?.reason, "Malformed");
  ssl("cms", "-encrypt", "-binary", "-in", "doc.txt", "-outform", "DER", "-out", "enveloped.p7m", "rsa.pem");
  assert.equal(Cms.parse(bytes("enveloped.p7m")).errorOrNull()?.reason, "Unsupported");
  assert.equal(Cms.parse("-----BEGIN CERTIFICATE-----\nMAA=\n-----END CERTIFICATE-----\n").errorOrNull()?.reason, "Malformed");
});

test("verify rejects signers whose KeyUsage forbids signing", async () => {
  const signed = Cms.parse((await Cms.sign(document, { key: keys.ec, certificate: certs.ec })).getOrThrow()).getOrThrow();
  const encryptionOnly = { ...certs.ec, canSign: false, keyUsage: ["keyEncipherment"] as const };
  assert.equal(await reason(Cms.verify({ ...signed, certificates: [encryptionOnly] })), "InvalidKey");
});
