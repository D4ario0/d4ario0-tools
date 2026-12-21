import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { createSecureContext } from "node:tls";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vite-plus/test";
import { Chain, Csr, Key, Pem, Pkcs12, X509 } from "@d4ario0/pki";

const dir = mkdtempSync(join(tmpdir(), "pki-create-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const ssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" }).toString();
/** OpenSSL output including stderr, where `pkcs12 -info` reports algorithms. */
function sslAll(...args: string[]) {
  const run = spawnSync("openssl", args, { cwd: dir, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout + run.stderr;
}
const write = (file: string, label: string, der: Uint8Array) => writeFileSync(join(dir, file), Pem.encode(label, der).getOrThrow());
const now = Math.floor(Date.now() / 1000) - 60;
const day = 86400;
const cn = (value: string): X509.Name => [{ type: "C", value: "US" }, { type: "O", value: "Modus, Test" }, { type: "CN", value }];
const reason = (result: { ok: boolean; error?: unknown }) =>
  (result as { error?: { reason?: { _tag: string } } }).error?.reason?._tag;

const rsa = (await Key.generate({ type: "RSA", bits: 2048 })).getOrThrow();
const keys: Record<string, Key.PrivateKey> = {
  rsa,
  "rsa-pss": { ...rsa, publicKey: { ...rsa.publicKey, type: "RSA-PSS" } as Key.PublicKey },
  p256: (await Key.generate({ type: "EC", curve: "P-256" })).getOrThrow(),
  p384: (await Key.generate({ type: "EC", curve: "P-384" })).getOrThrow(),
  p521: (await Key.generate({ type: "EC", curve: "P-521" })).getOrThrow(),
  ed25519: (await Key.generate({ type: "Ed25519" })).getOrThrow(),
};
const roots = new Map<string, Uint8Array>();
const ca = { basicConstraints: { ca: true }, keyUsage: ["keyCertSign", "cRLSign"] } as const;

test("generate makes keys that Node imports and X25519 keys that cannot sign", async () => {
  for (const key of Object.values(keys)) {
    const der = Key.toPkcs8(key).getOrThrow();
    assert.ok(createPrivateKey({ key: Buffer.from(der), format: "der", type: "pkcs8" }));
  }
  const x = (await Key.generate({ type: "X25519" })).getOrThrow();
  assert.equal(x.publicKey.type, "X25519");
  assert.equal(reason(await X509.create({ subject: cn("x"), notBefore: now, notAfter: now + day }, { key: x })), "UnsupportedAlgorithm");
  assert.equal(reason(await Key.generate({ type: "RSA", bits: 1024 as 2048 })), "InvalidArgument");
});

for (const [id, key] of Object.entries(keys)) {
  test("self-signed " + id + " roots verify in OpenSSL and Node", async () => {
    const der = (await X509.create({ subject: cn("Root " + id), notBefore: now, notAfter: now + 30 * day, ...ca }, { key })).getOrThrow();
    roots.set(id, der);
    write(id + ".pem", "CERTIFICATE", der);
    ssl("verify", "-x509_strict", "-CAfile", id + ".pem", id + ".pem");
    const text = ssl("x509", "-in", id + ".pem", "-noout", "-text");
    assert.match(text, /Subject: C=US, O=Modus, Test, CN=Root/);
    assert.match(text, /CA:TRUE/);
    if (id === "rsa-pss") assert.match(text, /rsassaPss/);
    const node = new X509Certificate(der);
    assert.ok(node.verify(node.publicKey));
    assert.ok(node.checkIssued(node));
    const cert = X509.parse(der).getOrThrow();
    assert.deepEqual(cert.authorityKeyId?.keyId, cert.subjectKeyId);
    assert.ok((await X509.verify(cert, cert)).getOrThrow());
    assert.ok(BigInt(cert.serialNumber) >= 1n << 158n);
  });
}

test("RSA keys sign with PSS on request and reject SHA-1 and foreign digests", async () => {
  const der = (await X509.create({ subject: cn("pss"), notBefore: now, notAfter: now + day, signature: { pss: true, hash: "SHA-384" } },
    { key: rsa })).getOrThrow();
  write("pss.pem", "CERTIFICATE", der);
  ssl("verify", "-CAfile", "pss.pem", "pss.pem");
  assert.match(ssl("x509", "-in", "pss.pem", "-noout", "-text"), /Hash Algorithm: sha384/);
  assert.equal(reason(await X509.create({ subject: cn("x"), notBefore: now, notAfter: now + day,
    signature: { hash: "SHA-1" as "SHA-256" } }, { key: rsa })), "UnsupportedAlgorithm");
  const restricted = { ...rsa, publicKey: { ...rsa.publicKey, type: "RSA-PSS", parameters: { hash: "SHA-512", mgfHash: "SHA-512", saltLength: 64 } } as Key.PublicKey };
  const own = (await X509.create({ subject: cn("restricted"), notBefore: now, notAfter: now + day }, { key: restricted })).getOrThrow();
  write("restricted.pem", "CERTIFICATE", own);
  ssl("verify", "-CAfile", "restricted.pem", "restricted.pem");
  assert.equal(reason(await X509.create({ subject: cn("x"), notBefore: now, notAfter: now + day, signature: { hash: "SHA-256" } },
    { key: restricted })), "InvalidKey");
});

test("a two-level CA issues a leaf that OpenSSL, Node and Chain accept", async () => {
  const root = X509.parse(roots.get("p384")!).getOrThrow();
  const sub = (await X509.create({
    subject: cn("Issuing CA"), publicKey: keys.rsa.publicKey, notBefore: now, notAfter: now + 20 * day,
    basicConstraints: { ca: true, pathLength: 0 }, keyUsage: ["keyCertSign", "cRLSign"],
    nameConstraints: { permitted: [{ type: "dns", value: ".example.org" }, { type: "ip", value: "10.0.0.0/8" }], excluded: [] },
  }, { key: keys.p384, certificate: root })).getOrThrow();
  const issuer = X509.parse(sub).getOrThrow();
  const leaf = (await X509.create({
    subject: [], publicKey: keys.ed25519.publicKey, notBefore: now, notAfter: now + 10 * day, serialNumber: 0x7a3f19c0d2e4b6a8f1c3e5d7092b4d6f8a1c3e50n,
    basicConstraints: { ca: false }, keyUsage: ["digitalSignature"], extendedKeyUsage: [X509.Purpose.serverAuth, X509.Purpose.clientAuth],
    subjectAltName: [{ type: "dns", value: "www.example.org" }, { type: "ip", value: "10.1.2.3" }, { type: "email", value: "a@example.org" }],
    crlDistributionPoints: [{ fullName: [{ type: "uri", value: "http://crl.example.org/ca.crl" }] }],
    authorityInfoAccess: { ocsp: ["http://ocsp.example.org"], caIssuers: ["http://example.org/ca.cer"] },
    policies: [{ oid: "2.23.140.1.2.1", cps: ["https://example.org/cps"] }],
    extra: [{ oid: "1.2.3.4", critical: false, value: Uint8Array.of(5, 0) }],
  }, { key: keys.rsa, certificate: issuer })).getOrThrow();
  write("root.pem", "CERTIFICATE", roots.get("p384")!);
  write("sub.pem", "CERTIFICATE", sub);
  write("leaf.pem", "CERTIFICATE", leaf);
  ssl("verify", "-x509_strict", "-CAfile", "root.pem", "-untrusted", "sub.pem", "leaf.pem");
  const text = ssl("x509", "-in", "leaf.pem", "-noout", "-text");
  for (const pattern of [/Subject Alternative Name: critical/, /DNS:www\.example\.org, IP Address:10\.1\.2\.3, email:a@example\.org/,
    /OCSP - URI:http:\/\/ocsp\.example\.org/, /URI:http:\/\/crl\.example\.org\/ca\.crl/, /TLS Web Server Authentication/,
    /Policy: 2\.23\.140\.1\.2\.1/, /7a:3f:19:c0/]) assert.match(text, pattern);
  assert.ok(new X509Certificate(leaf).checkIssued(new X509Certificate(sub)));
  assert.ok(new X509Certificate(leaf).verify(new X509Certificate(sub).publicKey));
  const parsed = X509.parse(leaf).getOrThrow();
  assert.equal(parsed.subject, "");
  assert.equal(parsed.serialNumber, "697904064409704021622991608207877247642600488528");
  assert.deepEqual(parsed.authorityKeyId?.keyId, issuer.subjectKeyId);
  assert.deepEqual(parsed.nameConstraints, undefined);
  assert.deepEqual(issuer.nameConstraints, { permitted: [{ type: "dns", value: ".example.org" }, { type: "ip", value: "10.0.0.0/8" }], excluded: [] });
  assert.deepEqual(parsed.policies, [{ oid: "2.23.140.1.2.1", cps: ["https://example.org/cps"] }]);
  const chain = await Chain.validate(parsed, { trustAnchors: [root], intermediates: [issuer] });
  assert.equal(chain.getOrThrow().length, 3);

  // A name outside the CA's constraints fails in both validators.
  const outside = (await X509.create({ subject: cn("outside"), publicKey: keys.p256.publicKey, notBefore: now, notAfter: now + day,
    subjectAltName: [{ type: "dns", value: "evil.test" }] }, { key: keys.rsa, certificate: issuer })).getOrThrow();
  write("outside.pem", "CERTIFICATE", outside);
  assert.throws(() => ssl("verify", "-CAfile", "root.pem", "-untrusted", "sub.pem", "outside.pem"));
  assert.equal((await Chain.validate(X509.parse(outside).getOrThrow(), { trustAnchors: [root], intermediates: [issuer] }))
    .errorOrNull()?.reason, "NameConstraints");

  // Tampering with the signed bytes breaks OpenSSL verification.
  const tampered = new Uint8Array(leaf);
  tampered[tampered.indexOf(0x77, 100)] ^= 1; // a "w" of www.example.org
  write("tampered.pem", "CERTIFICATE", tampered);
  assert.throws(() => ssl("verify", "-CAfile", "root.pem", "-untrusted", "sub.pem", "tampered.pem"));
});

test("create rejects unauthorised issuers and invalid fields", async () => {
  const root = X509.parse(roots.get("p256")!).getOrThrow();
  const base = { subject: cn("x"), publicKey: keys.ed25519.publicKey, notBefore: now, notAfter: now + day };
  const leafDer = (await X509.create(base, { key: keys.p256, certificate: root })).getOrThrow();
  const leaf = X509.parse(leafDer).getOrThrow();
  const limited = X509.parse((await X509.create({ ...base, publicKey: keys.p384.publicKey, basicConstraints: { ca: true, pathLength: 0 } },
    { key: keys.p256, certificate: root })).getOrThrow()).getOrThrow();
  const cases: [Promise<unknown> | unknown, string][] = [
    [X509.create(base, { key: keys.p384, certificate: root }), "InvalidKey"],
    [X509.create(base, { key: keys.ed25519, certificate: leaf }), "InvalidCertificate"],
    [X509.create({ ...base, basicConstraints: { ca: true } }, { key: keys.p384, certificate: limited }), "InvalidCertificate"],
    [X509.create(base, { key: keys.p256 }), "InvalidKey"],
    [X509.create({ ...base, subject: [] }, { key: keys.p256, certificate: root }), "InvalidArgument"],
    [X509.create({ ...base, notAfter: now - 1 }, { key: keys.p256, certificate: root }), "InvalidArgument"],
    [X509.create({ ...base, notBefore: 0.5 }, { key: keys.p256, certificate: root }), "InvalidArgument"],
    [X509.create({ ...base, subject: [{ type: "C", value: "USA" }] }, { key: keys.p256, certificate: root }), "InvalidArgument"],
    [X509.create({ ...base, subject: [{ type: "XX", value: "a" }] }, { key: keys.p256, certificate: root }), "InvalidArgument"],
    [X509.create({ ...base, serialNumber: 1n << 159n }, { key: keys.p256, certificate: root }), "InvalidArgument"],
    [X509.create({ ...base, serialNumber: 0n }, { key: keys.p256, certificate: root }), "InvalidArgument"],
    [X509.create({ ...base, basicConstraints: { ca: false, pathLength: 1 } }, { key: keys.p256, certificate: root }), "InvalidArgument"],
    [X509.create({ ...base, keyUsage: ["bogus" as X509.KeyUsage] }, { key: keys.p256, certificate: root }), "InvalidArgument"],
    [X509.create({ ...base, subjectAltName: [{ type: "ip", value: "300.1.1.1" }] }, { key: keys.p256, certificate: root }), "InvalidArgument"],
    [X509.create({ ...base, nameConstraints: { permitted: [{ type: "ip", value: "10.0.0.1/8" }], excluded: [] } },
      { key: keys.p256, certificate: root }), "InvalidArgument"],
    [X509.create({ ...base, subjectAltName: [{ type: "dns", value: "bücher.de" }] }, { key: keys.p256, certificate: root }), "InvalidArgument"],
    [X509.create({ ...base, extra: [{ oid: "2.5.29.19", critical: true, value: Uint8Array.of(0x30, 0) }], basicConstraints: { ca: false } },
      { key: keys.p256, certificate: root }), "InvalidArgument"],
  ];
  for (const [i, [result, expected]] of cases.entries())
    assert.equal(reason(await result as { ok: boolean }), expected, "case " + i);
});

for (const id of ["rsa", "rsa-pss", "p256", "p521", "ed25519"]) {
  test(id + " CSRs verify in OpenSSL and carry requested extensions", async () => {
    const der = (await Csr.create({
      subject: cn("req " + id), subjectAltName: [{ type: "dns", value: "req.example.org" }, { type: "ip", value: "2001:db8::7" }],
      keyUsage: ["digitalSignature"], extendedKeyUsage: [X509.Purpose.clientAuth],
    }, keys[id])).getOrThrow();
    write(id + ".csr", "CERTIFICATE REQUEST", der);
    assert.match(ssl("req", "-in", id + ".csr", "-noout", "-verify", "-text"),
      /DNS:req\.example\.org, IP Address:2001:DB8:0:0:0:0:0:7/);
    const request = Csr.parse(der).getOrThrow();
    assert.ok((await Csr.verify(request)).getOrThrow());
    assert.deepEqual(request.keyUsage, ["digitalSignature"]);
    assert.ok(Key.matches(request.publicKey!, keys[id].publicKey));
    // OpenSSL issues a certificate from our request.
    write("ca.key", "PRIVATE KEY", Key.toPkcs8(keys.rsa).getOrThrow());
    ssl("x509", "-req", "-in", id + ".csr", "-CA", "rsa.pem", "-CAkey", "ca.key", "-days", "1", "-copy_extensions", "copy",
      "-out", id + "-issued.pem");
    const issued = X509.parse(readFileSync(join(dir, id + "-issued.pem"), "utf8")).getOrThrow();
    assert.deepEqual(issued.subjectAltName, request.subjectAltName);
  });
}

test("parses and verifies OpenSSL requests, and rejects tampering", async () => {
  ssl("genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256", "-out", "openssl.key");
  ssl("req", "-new", "-key", "openssl.key", "-subj", "/CN=openssl/O=Example", "-addext", "subjectAltName=DNS:a.example,URI:https://a.example/",
    "-addext", "basicConstraints=critical,CA:false", "-passout", "pass:x", "-out", "openssl.csr");
  const pem = readFileSync(join(dir, "openssl.csr"), "utf8");
  const request = Csr.parse(pem).getOrThrow();
  assert.equal(request.subject, "O=Example,CN=openssl");
  assert.deepEqual(request.subjectAltName, [{ type: "dns", value: "a.example" }, { type: "uri", value: "https://a.example/" }]);
  assert.deepEqual(request.basicConstraints, { ca: false });
  assert.ok((await Csr.verify(request)).getOrThrow());

  // Plain requests without extensions, from OpenSSL and from us.
  ssl("req", "-new", "-key", "openssl.key", "-subj", "/CN=plain", "-out", "plain.csr");
  const plain = Csr.parse(readFileSync(join(dir, "plain.csr"), "utf8")).getOrThrow();
  assert.deepEqual(plain.extensions, []);
  assert.ok((await Csr.verify(plain)).getOrThrow());

  // Issue from the OpenSSL request with our CA, copying only the names we accept.
  const root = X509.parse(roots.get("ed25519")!).getOrThrow();
  const issued = (await X509.create({ subject: request.subjectDer, publicKey: request.publicKey, notBefore: now, notAfter: now + day,
    subjectAltName: request.subjectAltName }, { key: keys.ed25519, certificate: root })).getOrThrow();
  write("from-openssl.pem", "CERTIFICATE", issued);
  write("ed-root.pem", "CERTIFICATE", roots.get("ed25519")!);
  ssl("verify", "-CAfile", "ed-root.pem", "from-openssl.pem");
  assert.ok(new X509Certificate(issued).checkPrivateKey(createPrivateKeyFrom("openssl.key")));

  const der = Pem.decode(pem, "CERTIFICATE REQUEST").getOrThrow();
  const tampered = new Uint8Array(der);
  tampered[tampered.indexOf(0x6f)] ^= 1; // the "o" of openssl
  assert.equal((await Csr.verify(Csr.parse(tampered).getOrThrow())).getOrThrow(), false);
  assert.equal(reason(Csr.parse(der.subarray(0, -1))), "InvalidArgument");
  assert.equal(reason(Csr.parse("-----BEGIN CERTIFICATE-----\nMAA=\n-----END CERTIFICATE-----\n")), "InvalidArgument");
});

function createPrivateKeyFrom(file: string) {
  return createPrivateKey(readFileSync(join(dir, file), "utf8"));
}

test("PKCS#12 export opens in OpenSSL, Node and Pkcs12.identity", async () => {
  const root = X509.parse(roots.get("p256")!).getOrThrow();
  const leaf = (await X509.create({ subject: cn("Signer"), publicKey: keys.rsa.publicKey, notBefore: now, notAfter: now + day,
    keyUsage: ["digitalSignature", "nonRepudiation"] }, { key: keys.p256, certificate: root })).getOrThrow();
  const pfx = Pkcs12.create({ key: keys.rsa, certificates: [leaf, roots.get("p256")!], friendlyName: "Signing Key", iterations: 2048 },
    "pässword").getOrThrow();
  writeFileSync(join(dir, "export.p12"), pfx);
  const info = sslAll("pkcs12", "-in", "export.p12", "-passin", "pass:pässword", "-info", "-nodes");
  assert.match(info, /MAC: sha256, Iteration 2048/);
  assert.match(info, /PBES2, PBKDF2, AES-256-CBC, Iteration 2048, PRF hmacWithSHA256/);
  assert.match(info, /friendlyName: Signing Key/);
  assert.equal(info.match(/BEGIN CERTIFICATE/g)?.length, 2);
  assert.match(info, /BEGIN PRIVATE KEY/);
  assert.throws(() => ssl("pkcs12", "-in", "export.p12", "-passin", "pass:wrong", "-nodes"));
  assert.ok(createSecureContext({ pfx: Buffer.from(pfx), passphrase: "pässword" }));
  assert.throws(() => createSecureContext({ pfx: Buffer.from(pfx), passphrase: "wrong" }));

  const id = Pkcs12.identity(pfx, "pässword", now + 1).getOrThrow();
  assert.deepEqual(id.certificateDer, leaf);
  assert.ok(Key.matches(id.publicKey, keys.rsa.publicKey));
  const bags = Pkcs12.parse(pfx, "pässword").getOrThrow();
  assert.deepEqual(bags.keys[0].localKeyId, bags.certificates[0].localKeyId);
  assert.equal(bags.certificates[1].localKeyId, undefined);
  assert.equal(reason(Pkcs12.parse(pfx, "wrong")), "IntegrityFailed");

  // OpenSSL re-exports what it read, and we read that back.
  ssl("pkcs12", "-in", "export.p12", "-passin", "pass:pässword", "-nodes", "-out", "export.pem");
  ssl("pkcs12", "-export", "-in", "export.pem", "-passout", "pass:again", "-out", "again.p12");
  assert.ok(Key.matches(Pkcs12.identity(readFileSync(join(dir, "again.p12")), "again", now + 1).getOrThrow().publicKey, keys.rsa.publicKey));
});

test("PKCS#12 export of EC and Ed25519 keys, certificate-only stores and invalid input", () => {
  for (const id of ["p384", "ed25519"]) {
    const pfx = Pkcs12.create({ key: keys[id], certificates: [roots.get(id)!], iterations: 1000, encryptCertificates: false }, "x").getOrThrow();
    writeFileSync(join(dir, id + ".p12"), pfx);
    assert.match(sslAll("pkcs12", "-in", id + ".p12", "-passin", "pass:x", "-info", "-nodes"), /Certificate bag/);
    assert.ok(createSecureContext({ pfx: Buffer.from(pfx), passphrase: "x" }));
    const [bag] = Pkcs12.parse(pfx, "x").getOrThrow().keys;
    assert.ok(Key.matches(Key.readPrivate(bag.value).getOrThrow().publicKey, keys[id].publicKey));
    // A CA certificate is not a document signer.
    assert.equal(reason(Pkcs12.identity(pfx, "x", now + 1)), "InvalidCertificate");
  }
  const store = Pkcs12.create({ certificates: [roots.get("rsa")!, roots.get("p256")!], iterations: 1000 }, "x").getOrThrow();
  writeFileSync(join(dir, "store.p12"), store);
  assert.equal(ssl("pkcs12", "-in", "store.p12", "-passin", "pass:x", "-nokeys").match(/BEGIN CERTIFICATE/g)?.length, 2);
  assert.equal(Pkcs12.parse(store, "x").getOrThrow().certificates.length, 2);

  assert.equal(reason(Pkcs12.create({ key: keys.p256, certificates: [roots.get("rsa")!], iterations: 1000 }, "x")), "InvalidKey");
  assert.equal(reason(Pkcs12.create({ key: keys.p256, certificates: [], iterations: 1000 }, "x")), "InvalidKey");
  assert.equal(reason(Pkcs12.create({ certificates: [], iterations: 1000 }, "x")), "InvalidArgument");
  assert.equal(reason(Pkcs12.create({ certificates: [Uint8Array.of(0x30, 0)], iterations: 1000 }, "x")), "InvalidArgument");
  assert.equal(reason(Pkcs12.create({ certificates: [roots.get("rsa")!], iterations: 999 }, "x")), "InvalidArgument");
});

test("names: multi-valued RDNs, DER names, string types and IP forms", async () => {
  const subject: X509.Name = [{ type: "DC", value: "org" }, [{ type: "OU", value: "A" }, { type: "CN", value: "é" }],
    { type: "2.5.4.5", value: "42" }, { type: "1.2.840.113549.1.9.1", value: "a@example.org" }];
  const ips = ["::", "::1", "1::", "2001:db8::10.0.0.1", "fe80:0:0:0:0:0:0:1"];
  const der = (await X509.create({ subject, notBefore: now, notAfter: now + day,
    subjectAltName: ips.map(value => ({ type: "ip", value })) }, { key: keys.p256 })).getOrThrow();
  const cert = X509.parse(der).getOrThrow();
  assert.equal(cert.subject, "1.2.840.113549.1.9.1=#160d61406578616d706c652e6f7267,2.5.4.5=#13023432,OU=A+CN=é,DC=org");
  assert.deepEqual(cert.subjectAltName?.map(name => name.type === "ip" && name.value), ["::", "::1", "1::", "2001:db8::a00:1", "fe80::1"]);
  write("names.pem", "CERTIFICATE", der);
  assert.match(ssl("x509", "-in", "names.pem", "-noout", "-subject", "-nameopt", "RFC2253"), /CN=\\C3\\A9\+OU=A|OU=A\+CN=\\C3\\A9/);
  const again = (await X509.create({ subject: cert.subjectDer, notBefore: now, notAfter: now + day }, { key: keys.p256 })).getOrThrow();
  assert.deepEqual(X509.parse(again).getOrThrow().subjectDer, cert.subjectDer);
  for (const value of ["1:2:3:4:5:6:7:8:9", "1::2::3", "01.2.3.4", "::g", "1.2.3", "10.0.0.0/8"])
    assert.equal(reason(await X509.create({ subject, notBefore: now, notAfter: now + day,
      subjectAltName: [{ type: "ip", value }] }, { key: keys.p256 })), "InvalidArgument", value);
  assert.equal(reason(await Csr.create({ subject: [] }, keys.p256)), "InvalidArgument");
  assert.equal(reason(await Csr.create({ subject }, (await Key.generate({ type: "X25519" })).getOrThrow())), "UnsupportedAlgorithm");
});
