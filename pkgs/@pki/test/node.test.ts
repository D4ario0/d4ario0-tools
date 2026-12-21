import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vite-plus/test";
import { Key, Pkcs12 } from "@d4ario0/pki";
import { NodeKey, NodePkcs12 } from "@d4ario0/pki/Runtime/Node";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}.p12`, import.meta.url)));
const tag = (result: { ok: boolean; error?: unknown }) =>
  result.ok ? "ok" : (result.error as { reason: { _tag: string } }).reason._tag;
const now = Date.UTC(2027, 0, 1) / 1000;

for (const name of ["aes128-sha1", "aes256-sha256", "signer/aes256", "3des-sha1", "legacy-rc2-3des", "signer/legacy"]) {
  test(`NodePkcs12.parse matches Pkcs12.parse for ${name}`, () => {
    const bytes = fixture(name);
    assert.deepEqual(NodePkcs12.parse(bytes, "secret").getOrThrow(), Pkcs12.parse(bytes, "secret").getOrThrow());
    assert.equal(tag(NodePkcs12.parse(bytes, "wrong")), "IntegrityFailed");
  });
}

for (const name of ["signer/excessive-iterations", "signer/pbmac1"]) {
  test(`NodePkcs12 fails like Pkcs12 for ${name}`, () => {
    const bytes = fixture(name);
    assert.equal(tag(NodePkcs12.parse(bytes, "secret")), tag(Pkcs12.parse(bytes, "secret")));
    assert.equal(tag(NodePkcs12.identity(bytes, "secret", now, { trustedSingleKey: true })),
      tag(Pkcs12.identity(bytes, "secret", now)));
  });
}

test("NodePkcs12.identity matches Pkcs12.identity, with and without the native parser", () => {
  const bytes = fixture("signer/aes256");
  const expected = Pkcs12.identity(bytes, "secret", now).getOrThrow();
  assert.deepEqual(NodePkcs12.identity(bytes, "secret", now).getOrThrow(), expected);
  assert.deepEqual(NodePkcs12.identity(bytes, "secret", now, { trustedSingleKey: true }).getOrThrow(), expected);
  assert.equal(tag(NodePkcs12.identity(bytes, "wrong", now, { trustedSingleKey: true })), "IntegrityFailed");
});

test("NodePkcs12.create and Pkcs12.create read each other's output", () => {
  const { keys, certificates } = Pkcs12.parse(fixture("signer/aes256"), "secret").getOrThrow();
  const key = Key.readPrivate(keys[0].value).getOrThrow();
  const leaf = certificates.find(bag => bag.localKeyId)!.value;
  const options = { key, certificates: [leaf], iterations: 1000 };
  for (const [write, read] of [[NodePkcs12.create, Pkcs12.parse], [Pkcs12.create, NodePkcs12.parse]] as const) {
    const pfx = write(options, "pw").getOrThrow();
    const contents = read(pfx, "pw").getOrThrow();
    assert.deepEqual(contents.keys[0].value, Key.toPkcs8(key).getOrThrow());
    assert.deepEqual(contents.certificates[0].value, leaf);
  }
});

test("NodeKey encrypts and reads PKCS#8 interchangeably with Key", () => {
  const { keys } = Pkcs12.parse(fixture("signer/aes256"), "secret").getOrThrow();
  const key = Key.readPrivate(keys[0].value).getOrThrow();
  const fromNode = NodeKey.encryptPkcs8(key, "pw", { iterations: 1000 }).getOrThrow();
  const fromPortable = Key.encryptPkcs8(key, "pw", { iterations: 1000 }).getOrThrow();
  assert.deepEqual(Key.readPrivate(fromNode, { password: "pw" }).getOrThrow(), key);
  assert.deepEqual(NodeKey.readPrivate(fromPortable, { password: "pw" }).getOrThrow(), key);
  assert.equal(tag(NodeKey.readPrivate(fromPortable, { password: "wrong" })), tag(Key.readPrivate(fromPortable, { password: "wrong" })));
  // The default 600,000 iterations, natively.
  const strong = NodeKey.encryptPkcs8(key, "pw").getOrThrow();
  assert.deepEqual(NodeKey.readPrivate(strong, { password: "pw" }).getOrThrow(), key);
});
