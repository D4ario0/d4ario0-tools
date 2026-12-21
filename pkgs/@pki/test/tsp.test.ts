import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vite-plus/test";
import { Asn1, Chain, Cms, Der, Key, Pem, Tsp, X509 } from "@d4ario0/pki";

const dir = mkdtempSync(join(tmpdir(), "pki-tsp-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const ssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
const fails = (...args: string[]) => assert.notEqual(spawnSync("openssl", args, { cwd: dir }).status, 0, args.join(" "));
const bytes = (file: string) => new Uint8Array(readFileSync(join(dir, file)));
const pem = (file: string, label: string, der: Uint8Array) => writeFileSync(join(dir, file), Pem.encode(label, der).getOrThrow());
const now = Math.floor(Date.now() / 1000) - 60, day = 86400;
const reason = async (result: unknown) => ((await result) as { error?: { reason?: unknown } }).error?.reason;

// root -> issuing CA -> TSA (critical EKU timeStamping) and a document signer, made in TypeScript.
const rootKey = (await Key.generate({ type: "EC", curve: "P-256" })).getOrThrow();
const root = X509.parse((await X509.create({ subject: [{ type: "CN", value: "TSA Root" }], notBefore: now, notAfter: now + 30 * day,
  basicConstraints: { ca: true }, keyUsage: ["keyCertSign", "cRLSign"] }, { key: rootKey })).getOrThrow()).getOrThrow();
const subKey = (await Key.generate({ type: "EC", curve: "P-384" })).getOrThrow();
const sub = X509.parse((await X509.create({ subject: [{ type: "CN", value: "TSA Issuing CA" }], publicKey: subKey.publicKey,
  notBefore: now, notAfter: now + 20 * day, basicConstraints: { ca: true, pathLength: 0 }, keyUsage: ["keyCertSign"] },
{ key: rootKey, certificate: root })).getOrThrow()).getOrThrow();
const timeStamping = Der.encode(Asn1.sequence(Asn1.oid(X509.Purpose.timeStamping))).getOrThrow();
async function leaf(name: string, key: Key.PrivateKey, tsa: boolean, notAfter = now + 10 * day) {
  return X509.parse((await X509.create({ subject: [{ type: "CN", value: name }], publicKey: key.publicKey, notBefore: now, notAfter,
    keyUsage: tsa ? ["digitalSignature"] : ["digitalSignature", "nonRepudiation"],
    ...(tsa ? { extra: [{ oid: "2.5.29.37", critical: true, value: timeStamping }] } : {}) },
  { key: subKey, certificate: sub })).getOrThrow()).getOrThrow();
}
const tsaKey = (await Key.generate({ type: "RSA", bits: 2048 })).getOrThrow();
const tsa = await leaf("Modus TSA", tsaKey, true);
const signerKey = (await Key.generate({ type: "Ed25519" })).getOrThrow();
const signer = await leaf("Document Signer", signerKey, false);
pem("root.pem", "CERTIFICATE", root.der);
pem("sub.pem", "CERTIFICATE", sub.der);
pem("tsa.pem", "CERTIFICATE", tsa.der);
pem("tsa.key", "PRIVATE KEY", Key.toPkcs8(tsaKey).getOrThrow());
writeFileSync(join(dir, "chain.pem"), Pem.encode("CERTIFICATE", sub.der).getOrThrow());
writeFileSync(join(dir, "tsaserial"), "01\n");
writeFileSync(join(dir, "ts.cnf"), `[tsa]
default_tsa = main
[main]
dir = .
serial = ./tsaserial
crypto_device = builtin
signer_cert = ./tsa.pem
certs = ./chain.pem
signer_key = ./tsa.key
signer_digest = sha256
default_policy = 1.2.3.4.1
other_policies = 1.2.3.4.5
digests = sha256, sha384, sha512
accuracy = secs:1, millisecs:500, microsecs:100
clock_precision_digits = 3
ordering = yes
tsa_name = yes
ess_cert_id_chain = no
ess_cert_id_alg = sha256
`);
const document = "Modus RFC 3161 test document\n";
writeFileSync(join(dir, "doc.txt"), document);
const reply = (query: string, out: string) => ssl("ts", "-reply", "-queryfile", query, "-config", "ts.cnf", "-out", out);

test("our requests get OpenSSL responses that verify", async () => {
  for (const hash of ["SHA-256", "SHA-384", "SHA-512"] as const) {
    const request = Tsp.request(document, { hash }).getOrThrow();
    writeFileSync(join(dir, "req.tsq"), request.der);
    assert.match(ssl("ts", "-query", "-in", "req.tsq", "-text").toString(), /Certificate required: yes/);
    reply("req.tsq", "resp.tsr");
    const response = Tsp.parseResponse(bytes("resp.tsr")).getOrThrow();
    assert.equal(response.status, 0);
    const stamp = (await Tsp.verifyResponse(response, request)).getOrThrow();
    assert.ok(Math.abs(stamp.time - Date.now() / 1000) < 300);
    assert.match(ssl("ts", "-reply", "-in", "resp.tsr", "-text").toString(), /Time stamp: .*\.\d+ /); // fractional genTime
    assert.equal(stamp.policy, "1.2.3.4.1");
    assert.ok(Math.abs(stamp.accuracy! - 1.5001) < 1e-9);
    assert.equal(stamp.info.ordering, true);
    assert.equal(stamp.info.nonce, request.nonce);
    assert.equal(stamp.info.tsa?.type, "directory");
    assert.deepEqual(stamp.certificate.der, tsa.der);
    const chain = await Chain.validate(stamp.certificate, { trustAnchors: [root], intermediates: response.token!.signed.certificates, now: stamp.time });
    assert.equal(chain.getOrThrow().length, 3);
    assert.ok((await Tsp.verify(response.token!, { data: document })).ok);
    assert.equal(await reason(Tsp.verify(response.token!, { data: document + "x" })), "Imprint");
  }
});

test("responses are checked against their request", async () => {
  const request = Tsp.request(document).getOrThrow();
  writeFileSync(join(dir, "a.tsq"), request.der);
  reply("a.tsq", "a.tsr");
  const response = Tsp.parseResponse(bytes("a.tsr")).getOrThrow();
  const other = Tsp.request(document).getOrThrow();
  assert.equal(await reason(Tsp.verifyResponse(response, other)), "Nonce");
  assert.equal(await reason(Tsp.verifyResponse(response, { ...request, policy: "1.2.3.4.5" })), "Policy");
  assert.equal(await reason(Tsp.verifyResponse(response, { ...request, hash: "SHA-512" })), "Imprint");

  // A request for a policy the TSA does not offer is rejected with failInfo.
  writeFileSync(join(dir, "b.tsq"), Tsp.request(document, { policy: "1.2.3.9" }).getOrThrow().der);
  reply("b.tsq", "b.tsr");
  const rejected = Tsp.parseResponse(bytes("b.tsr")).getOrThrow();
  assert.equal(rejected.status, 2);
  assert.deepEqual(rejected.failInfo, ["unacceptedPolicy"]);
  assert.equal(await reason(Tsp.verifyResponse(rejected, request)), "Rejected");

  // Without certReq the TSA leaves its certificate out; supply it.
  const bare = Tsp.request(document, { certReq: false, nonce: false }).getOrThrow();
  writeFileSync(join(dir, "c.tsq"), bare.der);
  reply("c.tsq", "c.tsr");
  const noCerts = Tsp.parseResponse(bytes("c.tsr")).getOrThrow();
  assert.equal(noCerts.token!.signed.certificates.length, 0);
  assert.equal(await reason(Tsp.verifyResponse(noCerts, bare)), "Signature");
  assert.ok((await Tsp.verifyResponse(noCerts, bare, { certificates: [tsa] })).ok);

  // A flipped signature byte fails the CMS check.
  const token = response.token!;
  const [info] = token.signed.signers;
  const forged = { ...token, signed: { ...token.signed, signers: [{ ...info, signature: info.signature.map((b, i) => i === 5 ? b ^ 1 : b) }] } };
  assert.equal(await reason(Tsp.verify(forged, { data: document })), "Signature");
  assert.equal(Tsp.parseResponse(bytes("a.tsr").subarray(0, -1)).errorOrNull()?.reason, "Malformed");
});

test("OpenSSL verifies responses from our TSA", async () => {
  ssl("ts", "-query", "-data", "doc.txt", "-sha256", "-cert", "-out", "ours.tsq");
  const authority = { key: tsaKey, certificate: tsa, policy: "1.2.3.4.7", certificates: [sub] };
  const answer = (await Tsp.respond(bytes("ours.tsq"), authority, { serialNumber: 42n, accuracy: 2 })).getOrThrow();
  writeFileSync(join(dir, "ours.tsr"), answer);
  const verify = ["ts", "-verify", "-in", "ours.tsr", "-CAfile", "root.pem", "-untrusted", "sub.pem"];
  ssl(...verify, "-queryfile", "ours.tsq");
  ssl(...verify, "-data", "doc.txt");
  writeFileSync(join(dir, "other.txt"), "other");
  fails(...verify, "-data", "other.txt");
  const text = ssl("ts", "-reply", "-in", "ours.tsr", "-text").toString();
  assert.match(text, /Policy OID: 1\.2\.3\.4\.7/);
  assert.match(text, /Serial number: 0x2A/);
  assert.match(text, /Accuracy: 0x02 seconds/);

  // Our own reader agrees, and requests without certReq get no certificates.
  const request = Tsp.parseRequest(bytes("ours.tsq")).getOrThrow();
  assert.ok((await Tsp.verifyResponse(Tsp.parseResponse(answer).getOrThrow(), request)).ok);
  const bare = Tsp.request(document, { certReq: false }).getOrThrow();
  const bareAnswer = Tsp.parseResponse((await Tsp.respond(bare.der, authority)).getOrThrow()).getOrThrow();
  assert.ok((await Tsp.verifyResponse(bareAnswer, bare, { certificates: [tsa] })).ok);

  assert.equal(await reason(Tsp.respond(Tsp.request(document, { policy: "1.2.3" }).getOrThrow().der, authority)), "Policy");
  assert.equal(await reason(Tsp.respond(bare.der, { ...authority, certificate: signer, key: signerKey })), "TsaCertificate");
  assert.equal(await reason(Tsp.respond(bare.der, authority, { time: now + 11 * day })), "TsaCertificate");
  assert.equal(await reason(Tsp.respond(Uint8Array.of(0x30, 0), authority)), "Malformed");
});

test("CAdES-T: time-stamp a CMS signature, attach the token and verify it", async () => {
  const p7s = (await Cms.sign(document, { key: signerKey, certificate: signer }, { detached: true, certificates: [sub] })).getOrThrow();
  const [info] = Cms.parse(p7s).getOrThrow().signers;
  const request = Tsp.request(info.signature).getOrThrow();
  writeFileSync(join(dir, "sig.tsq"), request.der);
  reply("sig.tsq", "sig.tsr");
  const response = Tsp.parseResponse(bytes("sig.tsr")).getOrThrow();
  (await Tsp.verifyResponse(response, request)).getOrThrow();

  const stamped = Tsp.attach(p7s, response.token!.bytes).getOrThrow();
  writeFileSync(join(dir, "stamped.p7s"), stamped);
  ssl("cms", "-verify", "-binary", "-inform", "DER", "-in", "stamped.p7s", "-content", "doc.txt", "-CAfile", "root.pem",
    "-purpose", "any", "-cades", "-out", "/dev/null");
  const signed = Cms.parse(stamped).getOrThrow();
  const [verified] = (await Cms.verify(signed, { content: document, cades: true })).getOrThrow();
  const [token] = Tsp.signatureTimestamps(verified.info).getOrThrow();
  const stamp = (await Tsp.verify(token, { data: verified.info.signature })).getOrThrow();
  // Validate the signer at the proven time, not at its own claimed signingTime.
  assert.ok((await Chain.validate(verified.certificate, { trustAnchors: [root], intermediates: signed.certificates, now: stamp.time })).ok);
  assert.equal(await reason(Tsp.verify(token, { data: document })), "Imprint");
  assert.equal(Tsp.signatureTimestamps(Cms.parse(p7s).getOrThrow().signers[0]).getOrThrow().length, 0);

  // A second token appends to the existing unsigned attributes.
  const twice = Cms.parse(Tsp.attach(stamped, response.token!.bytes).getOrThrow()).getOrThrow();
  assert.equal(Tsp.signatureTimestamps(twice.signers[0]).getOrThrow().length, 2);
  assert.equal(Tsp.attach(stamped, response.token!.bytes, 3).errorOrNull()?.reason, "InvalidArgument");
});

test("request validates its options", () => {
  assert.equal(Tsp.request(document, { hash: "SHA-1" as "SHA-256" }).errorOrNull()?.reason, "InvalidArgument");
  assert.equal(Tsp.request(new Uint8Array(31), { prehashed: true }).errorOrNull()?.reason, "InvalidArgument");
  assert.equal(Tsp.request(document, { nonce: 0n }).errorOrNull()?.reason, "InvalidArgument");
  assert.equal(Tsp.request(document, { policy: "x" }).errorOrNull()?.reason, "InvalidArgument");
  const pre = Tsp.request(new Uint8Array(32), { prehashed: true, nonce: 7n }).getOrThrow();
  assert.deepEqual(Tsp.parseRequest(pre.der).getOrThrow(), pre);
});

test("an oversized genTime is Malformed, not a thrown RangeError", async () => {
  // GeneralizedTime (tag 0x18) of 1 MB of digits, with a long-form length.
  const size = 1_000_000;
  const genTime = new Uint8Array(5 + size).fill(0x31);
  genTime.set([0x18, 0x83, size >> 16, (size >> 8) & 0xff, size & 0xff]);
  const info = Der.encode(Asn1.sequence(
    Asn1.integer(1), Asn1.oid("1.2.3.4"),
    Asn1.sequence(Asn1.sequence(Asn1.oid("2.16.840.1.101.3.4.2.1")), Asn1.octetString(new Uint8Array(32))),
    Asn1.integer(1), Asn1.raw(genTime),
  )).getOrThrow();
  const token = (await Cms.sign(info, { key: tsaKey, certificate: tsa }, { contentType: "1.2.840.113549.1.9.16.1.4" })).getOrThrow();
  assert.equal(Tsp.parseToken(token).errorOrNull()?.reason, "Malformed");
});
