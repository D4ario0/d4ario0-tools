import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, test } from "vite-plus/test";
import { Chain, X509 } from "@d4ario0/pki";

const dir = mkdtempSync(join(tmpdir(), "pki-chain-"));
const ssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
const read = (id: string) => X509.parse(readFileSync(join(dir, id + ".pem"), "utf8")).getOrThrow();
const ca = "basicConstraints=critical,CA:true\nkeyUsage=critical,keyCertSign";
const san = "DNS:www.example.org,IP:10.1.2.3,IP:2001:db8::1,email:user@example.org,URI:https://www.example.org/";
function issue(id: string, key: string, issuer: string, extensions: string) {
  writeFileSync(join(dir, "extensions.cnf"), extensions + "\n");
  ssl("x509", "-req", "-in", key + ".csr", "-CA", issuer + ".pem", "-CAkey", issuer + ".key",
    "-days", "7", "-extfile", "extensions.cnf", "-out", id + ".pem");
}

beforeAll(() => {
  for (const key of ["root", "other", "issuer", "wrong", "sub", "leaf"]) {
    ssl("genpkey", "-algorithm", "ED25519", "-out", key + ".key");
    ssl("req", "-new", "-key", key + ".key", "-subj", "/CN=" + (key === "wrong" ? "issuer" : key), "-out", key + ".csr");
  }
  for (const id of ["root", "other"]) {
    ssl("req", "-new", "-x509", "-key", id + ".key", "-subj", "/CN=" + id, "-days", "30",
      "-addext", "basicConstraints=critical,CA:true,pathlen:1", "-out", id + ".pem");
  }
  issue("issuer", "issuer", "root", ca + "\nnameConstraints=critical,permitted;DNS:.example.org," +
    "excluded;DNS:deny.example.org,permitted;IP:10.0.0.0/255.128.0.0,permitted;IP:2001:db8::/ffff:ffff:8000::," +
    "permitted;email:example.org,permitted;URI:.example.org");
  issue("cross", "issuer", "other", ca);
  issue("wrong", "wrong", "root", ca);
  issue("not-ca", "issuer", "root", "basicConstraints=CA:false");
  issue("usage", "issuer", "root", "basicConstraints=CA:true\nkeyUsage=digitalSignature");
  issue("leaf", "leaf", "issuer", "subjectAltName=" + san);
  issue("unknown", "leaf", "issuer", "1.2.3.4=critical,DER:0500");
  issue("policy", "leaf", "issuer", "certificatePolicies=critical,1.2.3.4");
  issue("wildcard", "leaf", "issuer", "subjectAltName=DNS:*.sub.example.org");
  issue("sub", "sub", "issuer", ca);
  issue("deep", "leaf", "sub", "subjectAltName=DNS:deep.example.org");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const options = (...ids: string[]): Chain.Options => ({ trustAnchors: [read("root")], intermediates: ids.map(read) });
async function rejects(id: string, opts: Chain.Options, reason: Chain.ValidationError["reason"]) {
  const result = await Chain.validate(read(id), opts);
  assert.ok(!result.ok);
  assert.equal(result.error.reason, reason);
}

test("backtracks from a wrong key and an untrusted cross-signature", async () => {
  ssl("verify", "-CAfile", "root.pem", "-untrusted", "issuer.pem", "leaf.pem");
  const leaf = read("leaf"), issuer = read("issuer"), root = read("root");
  const result = await Chain.validate(leaf, { trustAnchors: [root], intermediates: [read("wrong"), read("cross"), issuer] });
  assert.deepEqual(result.getOrThrow(), [leaf, issuer, root]);
  await rejects("leaf", options("wrong"), "Signature");
  await rejects("leaf", options("cross", "other"), "Untrusted");
  await rejects("leaf", { trustAnchors: [], intermediates: [issuer, root] }, "Untrusted");
});

test("checks both validity boundaries and rejects non-finite time", async () => {
  const leaf = read("leaf"), opts = options("issuer");
  assert.ok((await Chain.validate(leaf, { ...opts, now: leaf.notBefore })).ok);
  await rejects("leaf", { ...opts, now: leaf.notBefore - 1 }, "NotYetValid");
  await rejects("leaf", { ...opts, now: leaf.notAfter + 1 }, "Expired");
  await rejects("leaf", { ...opts, now: NaN }, "InvalidTime");
});

test("rejects invalid issuers, unknown critical extensions and excessive path length", async () => {
  await rejects("leaf", options("not-ca"), "NotCA");
  await rejects("leaf", options("usage"), "KeyUsage");
  await rejects("unknown", options("issuer"), "CriticalExtension");
  await rejects("policy", options("issuer"), "CriticalExtension");
  await rejects("deep", options("issuer", "sub"), "PathLength");
});

test("checks every SAN against permitted and excluded subtrees", async () => {
  assert.ok((await Chain.validate(read("wildcard"), options("issuer"))).ok);
  for (const extra of ["DNS:deny.example.org", "DNS:*.example.org", "DNS:badexample.org", "DNS:example.org", "IP:10.128.0.0",
    "IP:2001:db8:8000::1", "email:user@sub.example.org", "URI:https://example.org@bad.org/", "URI:urn:test"]) {
    issue("blocked", "leaf", "issuer", "subjectAltName=" + san + "," + extra);
    await rejects("blocked", options("issuer"), "NameConstraints");
    if (extra === "DNS:*.example.org") continue; // Reject overlaps even when OpenSSL compares the literal wildcard.
    assert.throws(() => ssl("verify", "-CAfile", "root.pem", "-untrusted", "issuer.pem", "blocked.pem"));
  }
});

test("bounds searches with repeated issuer candidates", async () => {
  const der = readFileSync(join(dir, "not-ca.pem"), "utf8");
  const intermediates = Array.from({ length: 257 }, () => X509.parse(der).getOrThrow());
  await rejects("leaf", { trustAnchors: [read("root")], intermediates }, "SearchLimit");
});
