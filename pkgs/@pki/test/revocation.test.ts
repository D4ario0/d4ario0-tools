import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, test } from "vite-plus/test";
import { Chain, Crl, Ocsp, X509 } from "@d4ario0/pki";

const dir = mkdtempSync(join(tmpdir(), "pki-revocation-"));
const ssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
const bytes = (file: string) => new Uint8Array(readFileSync(join(dir, file)));
const text = (file: string) => readFileSync(join(dir, file), "utf8");
const cert = (id: string) => X509.parse(text(id + ".pem")).getOrThrow();
const nonce = Uint8Array.from({ length: 16 }, (_, i) => i);
const response = (file: string) => Ocsp.parse(bytes(file)).getOrThrow();
const crl = (file: string) => Crl.parse(text(file)).getOrThrow();

beforeAll(() => {
  writeFileSync(join(dir, "ca.cnf"), `[ca]
default_ca=main
[main]
database=index
new_certs_dir=.
certificate=ca.pem
private_key=ca.key
serial=serial
crlnumber=number
default_md=sha256
default_days=7
default_crl_days=2
policy=names
[names]
commonName=supplied
[leaf]
basicConstraints=CA:false
keyUsage=digitalSignature
[delegate]
basicConstraints=CA:false
keyUsage=digitalSignature
extendedKeyUsage=OCSPSigning
`);
  for (const file of ["serial", "number"]) writeFileSync(join(dir, file), "1000\n");
  writeFileSync(join(dir, "index"), "");
  const ca = (...args: string[]) => ssl("ca", "-batch", "-config", "ca.cnf", ...args);
  for (const id of ["ca", "leaf", "delegate"]) {
    ssl("genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256", "-out", id + ".key");
    const args = ["req", "-new", "-key", id + ".key", "-subj", "/CN=" + id];
    if (id === "ca") {
      ssl(...args, "-x509", "-days", "14", "-addext", "basicConstraints=critical,CA:true",
        "-addext", "keyUsage=keyCertSign,cRLSign,digitalSignature", "-out", "ca.pem");
    } else {
      ssl(...args, "-out", id + ".csr");
      ca("-in", id + ".csr", "-out", id + ".pem", "-extensions", id, "-notext");
    }
  }
  const issuer = cert("ca"), leaf = cert("leaf");
  const answer = (file: string, signer: string, ...args: string[]) => ssl("ocsp", "-index", "index", "-CA", "ca.pem",
    "-rsigner", signer + ".pem", "-rkey", signer + ".key", "-reqin", "request", "-respout", file, ...args);
  writeFileSync(join(dir, "request"), Ocsp.request(leaf, issuer, { nonce }).getOrThrow());
  answer("direct", "ca", "-ndays", "1", "-resp_no_certs");
  answer("delegated", "delegate", "-resp_key_id", "-ndays", "1");
  answer("missing", "delegate", "-resp_no_certs");
  answer("unauthorized", "leaf");
  answer("tampered", "ca", "-badsig");
  ca("-gencrl", "-out", "before.pem");
  ca("-revoke", "leaf.pem", "-crl_reason", "keyCompromise");
  ca("-gencrl", "-out", "after.pem");
  ssl("crl", "-in", "after.pem", "-outform", "DER", "-out", "after.der");
  writeFileSync(join(dir, "request"), Ocsp.request(leaf, issuer, { hash: "SHA-1" }).getOrThrow());
  answer("revoked", "ca", "-ndays", "1");
  writeFileSync(join(dir, "index"), text("index").split("\n").filter(line => !line.includes("/CN=leaf")).join("\n"));
  answer("unknown", "ca");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("complete CRLs: PEM, DER, reason, authenticated lookup and freshness", async () => {
  const issuer = cert("ca"), leaf = cert("leaf"), list = crl("after.pem");
  assert.deepEqual(list, Crl.parse(bytes("after.der")).getOrThrow());
  assert.equal(list.number, 4097n);
  assert.equal(Crl.lookup(crl("before.pem"), leaf.serialNumber), undefined);
  assert.equal(Crl.lookup(list, leaf.serialNumber)?.reason, 1);
  assert.equal((await Crl.verify(list, issuer)).getOrThrow(), true);
  assert.equal((await Crl.verify(list, issuer).map(ok => !ok)).getOrThrow(), false);
  assert.equal((await Crl.verify(list, leaf)).error?.reason, "WrongIssuer");
  assert.equal((await Crl.verify(list, issuer, { now: list.nextUpdate })).error?.reason, "Stale");
  assert.equal((await Crl.verify(list, issuer, { now: list.thisUpdate - 1 })).error?.reason, "Stale");
  assert.equal((await Crl.verify(list, issuer, { now: list.thisUpdate + 60, maxAge: 30 })).error?.reason, "Stale");
  const altered = bytes("after.der");
  altered[altered.length - 1] ^= 1;
  const checked = await Crl.verify(Crl.parse(altered).getOrThrow(), issuer);
  assert.ok(!checked.ok || !checked.value);
});

test("OpenSSL answers SHA-256 and SHA-1 CertIDs; both responder identifiers and delegated authorization", async () => {
  const issuer = cert("ca"), leaf = cert("leaf");
  const verify = (file: string, opts: Ocsp.VerifyOptions = {}) => Ocsp.verify(response(file), leaf, issuer, opts);
  for (const id of ["direct", "delegated"]) {
    const answer = (await verify(id, { nonce })).getOrThrow();
    assert.equal(answer.status, "good");
    assert.equal(answer.hash, "SHA-256");
    assert.equal((await verify(id, { now: answer.nextUpdate })).error?.reason, "Stale");
  }
  assert.equal((await verify("missing")).error?.reason, "Unauthorized");
  assert.equal((await verify("missing", { responders: [cert("delegate")] })).getOrThrow().status, "good");
  assert.equal((await verify("unauthorized")).error?.reason, "Unauthorized");
  assert.equal((await verify("tampered")).error?.reason, "Signature");
  assert.equal((await verify("direct", { nonce: new Uint8Array(16) })).error?.reason, "Nonce");
  assert.equal((await verify("revoked", { nonce })).error?.reason, "Nonce");
  const revoked = (await verify("revoked")).getOrThrow();
  assert.equal(revoked.hash, "SHA-1");
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.reason, 1);
  const unknown = (await verify("unknown")).getOrThrow();
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.nextUpdate, undefined);
  assert.equal((await verify("unknown", { now: unknown.thisUpdate + 86401 })).error?.reason, "Stale");
  assert.equal((await Ocsp.verify(response("direct"), cert("delegate"), issuer)).error?.reason, "NoMatch");
  assert.equal((await Ocsp.verify(response("direct"), cert("delegate"), issuer).mapError(error => error.reason)).error, "NoMatch");
  assert.equal(Ocsp.request(leaf, issuer, { nonce: new Uint8Array(2) }).error?.reason, "Nonce");
});

test("hard fail requires evidence; neither policy accepts a verified revocation even with conflicting good evidence", async () => {
  const leaf = cert("leaf"), trustAnchors = [cert("ca")];
  const check = (revocation?: Chain.RevocationOptions) => Chain.validate(leaf, { trustAnchors, revocation });
  assert.ok((await check()).ok);
  assert.equal((await check().map(path => path.length)).getOrThrow(), 2);
  assert.ok((await check({ mode: "soft-fail" })).ok);
  assert.ok((await check({ mode: "soft-fail", responses: [response("unknown"), response("tampered")] })).ok);
  assert.equal((await check({})).error?.reason, "RevocationUnknown");
  assert.equal((await check({ responses: [response("unknown"), response("tampered")] })).error?.reason, "RevocationUnknown");
  assert.ok((await check({ responses: [response("delegated")], nonce })).ok);
  assert.ok((await check({ crls: [crl("before.pem")] })).ok);
  for (const mode of ["hard-fail", "soft-fail"] as const) {
    assert.equal((await check({ mode, responses: [response("revoked")], crls: [crl("before.pem")] })).error?.reason, "Revoked");
    assert.equal((await check({ mode, responses: [response("direct")], crls: [crl("after.pem")] })).error?.reason, "Revoked");
  }
});

test("protocol errors and malformed evidence return typed failures", () => {
  assert.equal(Ocsp.parse(Uint8Array.of(48, 3, 10, 1, 3)).error?.reason, "ResponderError");
  assert.equal(Ocsp.parse(bytes("direct").subarray(1)).error?.reason, "Malformed");
  assert.equal(Crl.parse(bytes("after.der").subarray(0, 30)).error?.reason, "Malformed");
});
