import { assertOk, assertError, unwrapError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test, vi, onTestFinished } from "vite-plus/test";
import { Base64, Hex } from "@d4ario0/stdx";
import * as group from "@d4ario0/stdx/crypto";
import * as secure from "@d4ario0/stdx/crypto/secure-random";
import { CryptoError, SecureRandom } from "@d4ario0/stdx/crypto";
import * as Web from "@d4ario0/stdx/crypto";
import { uniformInt } from "../src/_internal/uniformInt.ts";

test("public exports and SHA-256 known answers", async () => {
  for (const name of Object.keys(Web) as (keyof typeof Web)[]) {
    assert.equal(group[name], Web[name]);
  }
  assert.equal(group.isCryptoError(new Error()), false);
  assert.deepEqual(Object.keys(Web).sort(), [
    "Aead",
    "Cipher",
    "CryptoError",
    "Hash",
    "Kdf",
    "KeyAgreement",
    "KeyFormat",
    "KeyWrap",
    "Mac",
    "Password",
    "SecureRandom",
    "Signature",
    "WebCrypto",
    "isCryptoError",
  ]);
  assert.equal(group.SecureRandom, secure);
  assert.equal(group.CryptoError, CryptoError);
  assert.equal(
    (await group.Hash.digest("abc")).map(Hex.encode).getOrThrow(),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(
    Hex.encode((await Web.Hash.digest("")).getOrThrow()),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
});

const algorithms = [
  ["SHA-256", "sha256"],
  ["SHA-384", "sha384"],
  ["SHA-512", "sha512"],
] as const;

test("digest accepts UTF-8, byte views and shared buffers without hashing adjacent bytes", async () => {
  const text = "mañana 🌞";
  const bytes = new TextEncoder().encode(text);
  for (const backing of [new ArrayBuffer(64), new SharedArrayBuffer(64)]) {
    const view = new Uint8Array(backing, 3, bytes.length);
    view.set(bytes);
    for (const [algorithm, name] of algorithms) {
      const expected = createHash(name).update(text).digest("hex");
      assert.equal(Hex.encode((await Web.Hash.digest(text, algorithm)).getOrThrow()), expected);
      assert.equal(Hex.encode((await Web.Hash.digest(view, algorithm)).getOrThrow()), expected);
    }
  }
});

test("RFC 4231 test case 1 and cross-checks for each HMAC algorithm", async () => {
  const secret = new Uint8Array(20).fill(0x0b);
  for (const [algorithm, name] of algorithms) {
    const key = (await Web.Mac.key(secret, algorithm)).getOrThrow();
    assert.equal(key.extractable, false);
    const tag = (await Web.Mac.sign("Hi There", key)).getOrThrow();
    if (name === "sha256")
      assert.equal(Hex.encode(tag), "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
    assert.equal(Hex.encode(tag), createHmac(name, secret).update("Hi There").digest("hex"));
    assert.ok((await Web.Mac.verify("Hi There", tag, key)).getOrThrow());
    assert.equal((await Web.Mac.verify("hi there", tag, key)).getOrThrow(), false);
    assert.equal((await Web.Mac.verify("Hi There", tag.subarray(1), key)).getOrThrow(), false);
    tag[0]! ^= 1;
    assert.equal((await Web.Mac.verify("Hi There", tag, key)).getOrThrow(), false);
  }
});

test("generated keys, mismatched keys and provider errors", async () => {
  const key = (await Web.Mac.generateKey()).getOrThrow();
  assert.equal(key.extractable, false);
  const message = new Uint8Array([0, 255, 42]);
  const tag = (await Web.Mac.sign(message, key)).getOrThrow();
  assert.ok((await Web.Mac.verify(message, tag, key)).getOrThrow());
  const other = (await Web.Mac.generateKey()).getOrThrow();
  assert.equal((await Web.Mac.verify(message, tag, other)).getOrThrow(), false);
  const wrong = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
  ]);
  const rejected = await Web.Mac.sign(message, wrong);
  assert.ok(unwrapError(rejected) instanceof CryptoError);
  assertError(await Web.Mac.key(new Uint8Array()));
  assertError(await Web.Hash.digest("", "SHA-1" as Web.Hash.Algorithm));
  assertError(await Web.Mac.generateKey("SHA-1" as Web.Mac.Algorithm));
});

test("sample large byte arrays and both interval conventions", () => {
  assert.equal(secure.randomBytes(0).getOrThrow().length, 0);
  assert.equal(secure.randomBytes(65537).getOrThrow().length, 65537);
  for (const n of [-1, 1.5, Infinity, NaN]) assertError(secure.randomBytes(n));
  assert.equal(secure.intBetween(2, 2).getOrThrow(), 2);
  assert.equal(secure.intBetween(2, 3, { halfOpen: true }).getOrThrow(), 2);
  assertError(secure.intBetween(2, 2, { halfOpen: true }));
  assertError(secure.intBetween(2, 1));
  assertError(secure.intBetween(1.5, 3));
  assertError(secure.intBetween(0, 2 ** 53));
  const sample = secure.intBetween(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER).getOrThrow();
  assert.ok(Number.isSafeInteger(sample));
  const draws = [0xffffffff, 5];
  assert.equal(
    uniformInt(() => draws.shift()!, 1, 6),
    6,
  );
  assert.equal(draws.length, 0);
  const items = Object.freeze([3, 1, 1, 2]);
  assert.deepEqual(secure.shuffle(items.values()).getOrThrow().sort(), [1, 1, 2, 3]);
  assert.deepEqual(secure.shuffle([]).getOrThrow(), []);
});

test("UUID and ULID layouts, same-millisecond ordering and clock rollback", () => {
  assert.match(
    secure.uuidV4().getOrThrow(),
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  );
  const time = 1700000000123;
  let now = time;
  const now$ = vi.spyOn(Date, "now").mockImplementation(() => now);
  onTestFinished(() => now$.mockRestore());
  const uuid = secure.uuidV7().getOrThrow();
  const ulid = secure.ulid().getOrThrow();
  assert.match(uuid, /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(parseInt(uuid.slice(0, 13).replace("-", ""), 16), time);
  assert.match(ulid, /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  assert.equal(
    [...ulid.slice(0, 10)].reduce((n, c) => n * 32 + alphabet.indexOf(c), 0),
    time,
  );
  const second = secure.uuidV7().getOrThrow(),
    next = secure.ulid().getOrThrow();
  assert.ok(second > uuid && next > ulid);
  now--;
  assert.ok(secure.uuidV7().getOrThrow() > second && secure.ulid().getOrThrow() > next);
});

test("unavailable crypto returns typed failures without a pseudo-random fallback", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto")!;
  try {
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: undefined });
    const result = await Web.Hash.digest("test", "SHA-256");
    assert.ok(unwrapError(result) instanceof CryptoError);
    assertError(await Web.Mac.generateKey());
    assertError(secure.randomBytes(4));
    assertError(secure.intBetween(0, 10));
    assertError(secure.shuffle([1, 2]));
    assertError(secure.uuidV4());
  } finally {
    Object.defineProperty(globalThis, "crypto", original);
  }
});

test("SHA-1 is available only through Digest.sha1", async () => {
  assert.equal(
    Hex.encode((await Web.Hash.sha1("abc")).getOrThrow()),
    "a9993e364706816aba3e25717850c26c9cd0d89d",
  );
  assert.equal(
    Hex.encode((await Web.Hash.sha1("")).getOrThrow()),
    "da39a3ee5e6b4b0d3255bfef95601890afd80709",
  );
  assert.equal(
    Base64.encode((await Web.Hash.sha1("abc")).getOrThrow()),
    "qZk+NkcGgWq6PiVxeFDCbJzQ2J0=",
  );
  const view = new Uint8Array([0, 97, 98, 99, 0]).subarray(1, 4);
  assert.deepEqual(
    (await Web.Hash.sha1(view)).getOrThrow(),
    (await Web.Hash.sha1("abc")).getOrThrow(),
  );
});

test("algorithm constants", async () => {
  assert.deepEqual([Web.Hash.Algorithm.SHA256, Web.Mac.Algorithm.SHA512], ["SHA-256", "SHA-512"]);
  assert.deepEqual(
    [
      Web.Signature.Algorithm.RsaPss,
      Web.KeyAgreement.Algorithm.X25519,
      Web.Cipher.Algorithm.AesCbc,
    ],
    ["RSA-PSS", "X25519", "AES-CBC"],
  );
  assertOk(await Web.Hash.digest("abc", Web.Hash.Algorithm.SHA384));
});
