import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vite-plus/test";
import { Asn1, Chain, Der, Key, Pem, Pkcs12, X509 } from "@d4ario0/pki";

const dir = mkdtempSync(join(tmpdir(), "pki-workers-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const ssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../test/fixtures/${name}.p12`, import.meta.url)));
const now = Math.floor(Date.now() / 1000) - 60, day = 86400;
const reason = (result: { ok: boolean }) => (result as { error?: { reason?: { _tag: string } } }).error?.reason?._tag;

test("async PBKDF2 reads the same PKCS#12 bags and identities as the TypeScript path", async () => {
  for (const name of ["signer/aes256", "aes128-sha1", "aes256-sha256", "signer/legacy", "3des-sha1"]) {
    const file = fixture(name);
    assert.deepEqual((await Pkcs12.parseAsync(file, "secret")).getOrThrow(), Pkcs12.parse(file, "secret").getOrThrow(), name);
    assert.equal(reason(await Pkcs12.parseAsync(file, "wrong")), "IntegrityFailed");
  }
  const signer = fixture("signer/aes256");
  assert.deepEqual((await Pkcs12.identityAsync(signer, "secret", 1_800_000_000)).getOrThrow(),
    Pkcs12.identity(signer, "secret", 1_800_000_000).getOrThrow());
  assert.equal(reason(await Pkcs12.parseAsync(fixture("signer/excessive-iterations"), "secret")), "InvalidArgument");
  assert.equal(reason(await Pkcs12.parseAsync(fixture("signer/pbmac1"), "secret")), "UnsupportedAlgorithm");
  assert.equal((await Pkcs12.parseAsync(signer, "secret").map(store => store.keys.length)).getOrThrow(), 1);
  assert.equal((await Pkcs12.identityAsync(signer, "secret", 1_800_000_000).map(id => id.certificateDer.length > 0)).getOrThrow(), true);
});

test("async PKCS#8 and PKCS#12 writers interoperate with OpenSSL", async () => {
  const key = (await Key.generate({ type: "EC", curve: "P-256" })).getOrThrow();
  const encrypted = (await Key.encryptPkcs8Async(key, "pässword", { iterations: 100_000 })).getOrThrow();
  writeFileSync(join(dir, "key.pem"), Pem.encode("ENCRYPTED PRIVATE KEY", encrypted).getOrThrow());
  assert.match(ssl("pkey", "-in", "key.pem", "-passin", "pass:pässword", "-noout", "-text").toString(), /NIST CURVE: P-256/);
  assert.ok(Key.matches(Key.readPrivate(encrypted, { password: "pässword" }).getOrThrow().publicKey, key.publicKey));

  ssl("genpkey", "-algorithm", "ED25519", "-aes-256-cbc", "-pass", "pass:x", "-out", "ed.pem");
  const pem = readFileSync(join(dir, "ed.pem"), "utf8");
  assert.deepEqual((await Key.readPrivateAsync(pem, { password: "x" })).getOrThrow(), Key.readPrivate(pem, { password: "x" }).getOrThrow());
  assert.equal(reason(await Key.readPrivateAsync(pem, { password: "y" })), "DecryptionFailed");
  assert.equal(reason(await Key.readPrivateAsync(pem)), "InvalidArgument");
  assert.equal(reason(await Key.encryptPkcs8Async(key, "x", { iterations: 999 })), "InvalidArgument");
  assert.ok((await Key.encryptPkcs8Async(key, "x", { iterations: 1000 }).flatMap(der => Key.readPrivateAsync(der, { password: "x" }))).ok);

  const cert = (await X509.create({ subject: [{ type: "CN", value: "async" }], notBefore: now, notAfter: now + day }, { key })).getOrThrow();
  const pfx = (await Pkcs12.createAsync({ key, certificates: [cert], iterations: 50_000, friendlyName: "async" }, "pw")).getOrThrow();
  assert.ok((await Pkcs12.createAsync({ certificates: [cert] }, "pw").map(bytes => bytes.length)).getOrThrow() > 0);
  writeFileSync(join(dir, "async.p12"), pfx);
  assert.match(ssl("pkcs12", "-in", "async.p12", "-passin", "pass:pw", "-nodes").toString(), /friendlyName: async/);
  assert.equal(Pkcs12.parse(pfx, "pw").getOrThrow().keys.length, 1);
});

test("Web Crypto and TypeScript ECDSA accept and reject the same signatures", async () => {
  const n = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n; // P-256 order
  const key = (await Key.generate({ type: "EC", curve: "P-256" })).getOrThrow();
  const cert = X509.parse((await X509.create({ subject: [{ type: "CN", value: "ecdsa" }], notBefore: now, notAfter: now + day },
    { key })).getOrThrow()).getOrThrow();
  const [r, s] = Der.parse(cert.signature).flatMap(Der.children).getOrThrow().map(part => Der.integer(part).getOrThrow());
  const encode = (...parts: Asn1.Value[]) => Der.encode(Asn1.sequence(...parts)).getOrThrow();
  const variants: Record<string, Uint8Array> = {
    original: cert.signature,
    highS: encode(Asn1.integer(r), Asn1.integer(n - s)),
    wrongS: encode(Asn1.integer(r), Asn1.integer(s ^ 1n)),
    zeroR: encode(Asn1.integer(0), Asn1.integer(s)),
    rOverOrder: encode(Asn1.integer(r + n), Asn1.integer(s)),
    oneInteger: encode(Asn1.integer(r)),
    trailing: Uint8Array.of(...cert.signature, 0),
    raw: new Uint8Array(64),
  };
  for (const [name, signature] of Object.entries(variants)) {
    const forged = { ...cert, signature };
    const sync = await X509.verify(forged, cert, { ecdsa: "sync" });
    const web = await X509.verify(forged, cert, { ecdsa: "web" });
    assert.equal(web.ok && web.value, sync.ok && sync.value, name);
    if (name === "original" || name === "highS") assert.equal(web.ok && web.value, true, name);
  }
  for (const curve of ["P-384", "P-521"] as const) {
    const other = (await Key.generate({ type: "EC", curve })).getOrThrow();
    const signed = X509.parse((await X509.create({ subject: [{ type: "CN", value: curve }], notBefore: now, notAfter: now + day },
      { key: other })).getOrThrow()).getOrThrow();
    assert.equal((await X509.verify(signed, signed, { ecdsa: "web" })).getOrThrow(), true, curve);
  }
  assert.equal(reason(await X509.verify(cert, cert, { ecdsa: "native" as "web" })), "InvalidArgument");
});

test("signature cache remembers only valid signatures, is bounded and keyed by signer", async () => {
  const key = (await Key.generate({ type: "EC", curve: "P-256" })).getOrThrow();
  const other = (await Key.generate({ type: "EC", curve: "P-256" })).getOrThrow();
  const make = async (cn: string) => X509.parse((await X509.create({ subject: [{ type: "CN", value: cn }], notBefore: now,
    notAfter: now + day }, { key })).getOrThrow()).getOrThrow();
  const a = await make("a"), b = await make("b"), c = await make("c");
  const cache = X509.signatureCache({ maxEntries: 2 }).getOrThrow();
  assert.equal((await X509.verify(a, key.publicKey, { cache })).getOrThrow(), true);
  assert.equal(cache.size, 1);
  assert.equal((await X509.verify(a, other.publicKey, { cache })).getOrThrow(), false);
  assert.equal(cache.size, 1);
  const forged = { ...a, signature: a.signature.map((byte, i) => i === 8 ? byte ^ 1 : byte) };
  assert.equal((await X509.verify(forged, key.publicKey, { cache })).getOrThrow(), false);
  await X509.verify(b, key.publicKey, { cache });
  await X509.verify(c, key.publicKey, { cache });
  assert.equal(cache.size, 2);
  cache.clear();
  assert.equal(cache.size, 0);
  for (const maxEntries of [0, 1.5, 1_000_001]) {
    const invalid = X509.signatureCache({ maxEntries });
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.equal(invalid.error.kind, "InvalidArgument");
  }
  const foreign = { maxEntries: 1, size: 0, clear: () => {} };
  assert.equal(reason(await X509.verify(a, key.publicKey, { cache: foreign })), "InvalidArgument");
});

test("trust stores are immutable, reusable and keep intermediates per validation", async () => {
  const rootKey = (await Key.generate({ type: "Ed25519" })).getOrThrow();
  const root = X509.parse((await X509.create({ subject: [{ type: "CN", value: "Store Root" }], notBefore: now, notAfter: now + day,
    basicConstraints: { ca: true }, keyUsage: ["keyCertSign"] }, { key: rootKey })).getOrThrow()).getOrThrow();
  const subKey = (await Key.generate({ type: "Ed25519" })).getOrThrow();
  const sub = X509.parse((await X509.create({ subject: [{ type: "CN", value: "Store Sub" }], publicKey: subKey.publicKey,
    notBefore: now, notAfter: now + day, basicConstraints: { ca: true }, keyUsage: ["keyCertSign"] },
  { key: rootKey, certificate: root })).getOrThrow()).getOrThrow();
  const leaf = X509.parse((await X509.create({ subject: [{ type: "CN", value: "leaf" }], publicKey: rootKey.publicKey,
    notBefore: now, notAfter: now + day }, { key: subKey, certificate: sub })).getOrThrow()).getOrThrow();
  const anchors = [root];
  const store = Chain.trustStore(anchors);
  anchors.length = 0;
  const cache = X509.signatureCache();
  assert.equal((await Chain.validate(leaf, { trustAnchors: store, intermediates: [sub], cache })).getOrThrow().length, 3);
  assert.equal(cache.size, 2);
  assert.equal((await Chain.validate(leaf, { trustAnchors: store, intermediates: [sub], cache })).getOrThrow().length, 3);
  // The intermediate from the previous call is not remembered by the store.
  assert.equal((await Chain.validate(leaf, { trustAnchors: store })).errorOrNull()?.reason, "Untrusted");
  assert.equal((await Chain.validate(leaf, { trustAnchors: { anchors: [root] }, intermediates: [sub] })).errorOrNull()?.reason, "Untrusted");
  assert.ok(Object.isFrozen(store.anchors));
});
