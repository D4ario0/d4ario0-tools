import { assertError, unwrapError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, test } from "vite-plus/test";
import { Key, X509 } from "@d4ario0/pki";

// OpenSSL builds a CA and leaves that exercise every parsed extension and signature scheme.
const config = `
[ca]
basicConstraints = critical, CA:true, pathlen:1
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
nameConstraints = critical, permitted;DNS:.example.com, permitted;IP:10.0.0.0/255.0.0.0, permitted;IP:2001:db8::/ffff:ffff::, excluded;email:bad.example.com
certificatePolicies = 2.23.140.1.2.1

[leaf]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth, clientAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid, issuer:always
subjectAltName = @names
issuerAltName = URI:https://ca.example.com
crlDistributionPoints = URI:http://crl.example.com/ca.crl
authorityInfoAccess = OCSP;URI:http://ocsp.example.com, caIssuers;URI:http://ca.example.com/ca.der
certificatePolicies = @policy
1.2.3.4 = critical, DER:0500

[names]
DNS.1 = www.example.com
DNS.2 = *.example.com
IP.1 = 10.1.2.3
IP.2 = 2001:db8:0:0:1:0:0:1
email.1 = admin@example.com
URI.1 = https://www.example.com/
dirName.1 = directory
otherName.1 = 1.3.6.1.4.1.311.20.2.3;UTF8:user@example.com
RID.1 = 1.2.3.4.5

[directory]
CN = Directory Name
O = Example

[policy]
policyIdentifier = 1.3.6.1.4.1.99999.1
CPS.1 = https://example.com/cps

[plain]
keyUsage = digitalSignature
`;

let dir = "";
let sha1Available = false;
const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
const read = (name: string) => X509.parse(readFileSync(join(dir, name), "utf8")).getOrThrow();
const native = (name: string) => new X509Certificate(readFileSync(join(dir, name)));

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pki-x509-"));
  writeFileSync(join(dir, "ext.cnf"), config);
  openssl("genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-384", "-out", "ca.key");
  openssl("req", "-x509", "-new", "-key", "ca.key", "-sha384", "-days", "30", "-subj", "/CN=Test CA/O=Modus",
    "-config", "ext.cnf", "-extensions", "ca", "-out", "ca.pem");
  const sign = (key: string, out: string, extensions: string, ...options: string[]) => {
    openssl("req", "-new", "-key", key, "-subj", "/CN=" + out, "-out", out + ".csr");
    openssl("x509", "-req", "-in", out + ".csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-days", "7",
      "-extfile", "ext.cnf", "-extensions", extensions, "-out", out + ".pem", ...options);
  };
  openssl("genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", "rsa.key");
  openssl("genpkey", "-algorithm", "ED25519", "-out", "ed.key");
  sign("rsa.key", "leaf", "leaf", "-sha256");
  sign("ed.key", "ed-leaf", "plain", "-sha512");
  // Self-signed RSA-PSS, PKCS#1 SHA-1 and Ed25519 certificates.
  openssl("req", "-x509", "-new", "-key", "rsa.key", "-subj", "/CN=pss", "-sha256", "-days", "7",
    "-sigopt", "rsa_padding_mode:pss", "-sigopt", "rsa_pss_saltlen:32", "-out", "pss.pem");
  // Fedora and RHEL policies refuse SHA-1 signatures unless allowed. Skip the case if still refused.
  writeFileSync(join(dir, "sha1.cnf"), "openssl_conf = init\n[init]\nalg_section = evp\n[evp]\nrh-allow-sha1-signatures = yes\n");
  try {
    execFileSync("openssl", ["req", "-x509", "-new", "-key", "rsa.key", "-subj", "/CN=sha1", "-sha1", "-days", "7",
      "-out", "sha1.pem"], { cwd: dir, stdio: "pipe", env: { ...process.env, OPENSSL_CONF: join(dir, "sha1.cnf") } });
    sha1Available = true;
  } catch {
    sha1Available = false;
  }
  openssl("req", "-x509", "-new", "-key", "ed.key", "-subj", "/CN=ed", "-days", "7", "-out", "ed.pem");
  openssl("genpkey", "-algorithm", "RSA-PSS", "-pkeyopt", "rsa_keygen_bits:2048", "-pkeyopt", "rsa_pss_keygen_md:sha256",
    "-pkeyopt", "rsa_pss_keygen_mgf1_md:sha256", "-pkeyopt", "rsa_pss_keygen_saltlen:32", "-out", "pss-key.key");
  openssl("req", "-x509", "-new", "-key", "pss-key.key", "-subj", "/CN=pss key", "-days", "7", "-out", "pss-key.pem");
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("CA extensions: BasicConstraints, KeyUsage, NameConstraints and policies", () => {
  const ca = read("ca.pem");
  assert.equal(ca.subject, "O=Modus,CN=Test CA");
  assert.deepEqual(ca.basicConstraints, { ca: true, pathLength: 1 });
  assert.deepEqual(ca.keyUsage, ["keyCertSign", "cRLSign"]);
  assert.equal(ca.canSign, false);
  assert.deepEqual(ca.nameConstraints, {
    permitted: [
      { type: "dns", value: ".example.com" },
      { type: "ip", value: "10.0.0.0/8" },
      { type: "ip", value: "2001:db8::/32" },
    ],
    excluded: [{ type: "email", value: "bad.example.com" }],
  });
  assert.deepEqual(ca.policies, [{ oid: "2.23.140.1.2.1", cps: [] }]);
  assert.deepEqual(ca.unhandledCritical, []);
  assert.ok(ca.publicKey?.type === "EC" && ca.publicKey.curve === "P-384");
  assert.deepEqual(ca.extensions.map(extension => [extension.oid, extension.critical]), [
    ["2.5.29.19", true], ["2.5.29.15", true], ["2.5.29.14", false], ["2.5.29.30", true], ["2.5.29.32", false],
  ]);
});

test("leaf extensions agree with OpenSSL and Node", () => {
  const ca = read("ca.pem");
  const leaf = read("leaf.pem");
  const node = native("leaf.pem");
  assert.deepEqual(leaf.basicConstraints, { ca: false });
  assert.deepEqual(leaf.extendedKeyUsage, [X509.Purpose.serverAuth, X509.Purpose.clientAuth]);
  assert.deepEqual(leaf.extendedKeyUsage, node.keyUsage);
  assert.deepEqual(leaf.subjectAltName, [
    { type: "dns", value: "www.example.com" },
    { type: "dns", value: "*.example.com" },
    { type: "ip", value: "10.1.2.3" },
    { type: "ip", value: "2001:db8::1:0:0:1" },
    { type: "email", value: "admin@example.com" },
    { type: "uri", value: "https://www.example.com/" },
    { type: "directory", value: "O=Example,CN=Directory Name", der: (leaf.subjectAltName![6] as { der: Uint8Array }).der },
    { type: "other", oid: "1.3.6.1.4.1.311.20.2.3", value: Uint8Array.of(12, 16, ...Buffer.from("user@example.com")) },
    { type: "registeredId", value: "1.2.3.4.5" },
  ]);
  assert.deepEqual(leaf.issuerAltName, [{ type: "uri", value: "https://ca.example.com" }]);
  assert.deepEqual(leaf.authorityKeyId?.keyId, ca.subjectKeyId);
  assert.equal(leaf.authorityKeyId?.serialNumber, ca.serialNumber);
  assert.deepEqual(leaf.authorityKeyId?.issuer?.map(name => name.type === "directory" && name.value), [ca.subject]);
  assert.deepEqual(leaf.crlDistributionPoints, [{ fullName: [{ type: "uri", value: "http://crl.example.com/ca.crl" }] }]);
  assert.deepEqual(leaf.authorityInfoAccess, { ocsp: ["http://ocsp.example.com"], caIssuers: ["http://ca.example.com/ca.der"] });
  assert.equal(node.infoAccess?.trim(), "OCSP - URI:http://ocsp.example.com\nCA Issuers - URI:http://ca.example.com/ca.der");
  assert.deepEqual(leaf.policies, [{ oid: "1.3.6.1.4.1.99999.1", cps: ["https://example.com/cps"] }]);
  assert.deepEqual(leaf.unhandledCritical, ["1.2.3.4"]);
  assert.deepEqual(leaf.extensions.at(-1), { oid: "1.2.3.4", critical: true, value: Uint8Array.of(5, 0) });
  assert.deepEqual(Buffer.from(leaf.issuerDer), Buffer.from(ca.subjectDer));
  assert.deepEqual(Buffer.from(leaf.tbs), Buffer.from(node.raw).subarray(4, 4 + leaf.tbs.length));
});

test("verify accepts ECDSA, Ed25519, RSA PKCS#1 and RSA-PSS signatures and rejects tampering", async () => {
  const ca = read("ca.pem");
  for (const [name, issuer] of [["leaf.pem", ca], ["ed-leaf.pem", ca], ["pss.pem", "self"], ["ed.pem", "self"],
    ["pss-key.pem", "self"]] as const) {
    const cert = read(name);
    const signer = issuer === "self" ? cert : issuer;
    assert.equal((await X509.verify(cert, signer)).getOrThrow(), true, name);
    assert.equal((await X509.verify(cert, signer.publicKey!)).getOrThrow(), true, name);
    const tampered = { ...cert, tbs: Uint8Array.from(cert.tbs, (byte, i) => i === 20 ? byte ^ 1 : byte) };
    assert.equal((await X509.verify(tampered, signer)).getOrThrow(), false, name);
    const forged = { ...cert, signature: Uint8Array.from(cert.signature, (byte, i) => i === 10 ? byte ^ 1 : byte) };
    assert.equal((await X509.verify(forged, signer)).getOrThrow(), false, name);
  }
  assert.equal(read("pss.pem").signatureAlgorithm, "1.2.840.113549.1.1.10");
  const pssKey = read("pss-key.pem").publicKey;
  assert.deepEqual(pssKey?.type === "RSA-PSS" && pssKey.parameters, { hash: "SHA-256", mgfHash: "SHA-256", saltLength: 32 });
  // The same RSA key pair under rsaEncryption and id-RSASSA-PSS.
  assert.ok(Key.matches(read("pss.pem").publicKey!, read("leaf.pem").publicKey!));

  const other = read("leaf.pem");
  assert.equal((await X509.verify(read("pss.pem"), other)).getOrThrow(), true);
  assertError(await X509.verify(read("ed-leaf.pem"), read("ed.pem")));
  const mismatch = await X509.verify(read("leaf.pem"), read("ed.pem"));
  assert.equal(unwrapError(mismatch).reason._tag, "InvalidKey");

  if (!sha1Available) return;
  const sha1 = read("sha1.pem");
  const refused = await X509.verify(sha1, sha1);
  assert.equal(unwrapError(refused).reason._tag, "UnsupportedAlgorithm");
  assert.equal((await X509.verify(sha1, sha1, { allowSha1: true })).getOrThrow(), true);
});
