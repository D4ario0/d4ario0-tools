import { assertError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "vite-plus/test";
import { Der } from "@d4ario0/pki";

const hex = (value: string) => new Uint8Array(Buffer.from(value.replaceAll(" ", ""), "hex"));
const parse = (value: string) => Der.parse(hex(value)).getOrThrow();
const ber = { encoding: "ber" } as const;

test("DER retains views and absolute offsets within a sliced input", () => {
  const bytes = hex("ff 3008 a003020105 0401aa ff").subarray(1, 11);
  const root = Der.parse(bytes).getOrThrow();
  const [field, octets] = Der.children(root).getOrThrow();
  assert.equal(field.offset, 2);
  assert.equal(octets.offset, 7);
  assert.equal(field.raw.buffer, bytes.buffer);
  assert.deepEqual(field.raw, hex("a003020105"));
  assert.deepEqual(field.content, hex("020105"));
  assert.equal(Der.explicit(field, 0).flatMap(Der.integer).getOrThrow(), 5n);
  assert.deepEqual(Der.octets(octets).getOrThrow(), hex("aa"));
  assertError(Der.explicit(field, 1));
  assertError(Der.explicit(parse("a000"), 0));
  assertError(Der.explicit(parse("a00405000500"), 0));
  assertError(Der.children(octets));
});

test("signed integers, unsigned magnitudes, OIDs and bit strings", () => {
  assert.equal(Der.integer(parse("0202ff7f")).getOrThrow(), -129n);
  assert.equal(Der.integer(parse("020900ffffffffffffffff")).getOrThrow(), (1n << 64n) - 1n);
  assert.deepEqual(Der.unsigned(parse("02020080")).getOrThrow(), hex("80"));
  assert.deepEqual(Der.unsigned(parse("020100")).getOrThrow(), hex("00"));
  assertError(Der.unsigned(parse("020180")));
  assert.equal(Der.oid(parse("0603883703")).getOrThrow(), "2.999.3");
  assert.deepEqual(Der.bitString(parse("030203f8")).getOrThrow(), { bytes: hex("f8"), unusedBits: 3 });
  const nil = parse("0500");
  for (const decode of [Der.oid, Der.integer, Der.unsigned, Der.bitString, Der.octets])
    assertError(decode(nil));
});

test("DER rejects malformed headers, values, enclosing lengths and trailing data", () => {
  for (const input of [
    "", "30", "0481", "048201", "048180", "04ff", "048101ff", "0482000100", "048900ffffffffffffffff",
    "050000", "050100", "0000", "3003000000", "30020401ff", "30030201", "1000", "2200", "1f00",
    "010101", "0200", "02020001", "0202ffff", "0300", "030108", "030101", "03020307",
    "0600", "060180", "060181", "06028001", "30800000", "2400",
  ]) {
    const result = Der.parse(hex(input));
    assert.ok(!result.ok && result.error instanceof Der.MalformedDer, input);
  }
  assert.equal(Der.parse(hex("30020401ff")).errorOrNull()?.offset, 2);
  assert.equal(parse("048180" + "00".repeat(128)).content.length, 128);
});

test("BER opt-in handles nested indefinite OCTET STRINGs and preserves end markers only in raw", () => {
  const input = hex("3080 2480 0401aa 2480 0402bbcc 0000 0000 020100 0000");
  assertError(Der.parse(input));
  const root = Der.parse(input, ber).getOrThrow();
  const [chunks, next] = Der.children(root).getOrThrow();
  assert.deepEqual(root.raw, input);
  assert.deepEqual(chunks.content, hex("0401aa 2480 0402bbcc 0000"));
  assert.deepEqual(Der.octets(chunks).getOrThrow(), hex("aabbcc"));
  assert.equal(Der.integer(next).getOrThrow(), 0n);
  assert.ok(Der.parse(hex("04820001aa"), ber).ok);
  for (const input of ["04800000", "3080", "308000", "30800500", "30020000", "24800201000000", "300230800000"])
    assertError(Der.parse(hex(input), ber));
  const deep = hex("3080".repeat(1000) + "0000".repeat(1000));
  assertError(Der.parse(deep, ber));
});

test("RSA SPKI from Node agrees with DER algorithm, modulus and exponent", () => {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const bytes = publicKey.export({ type: "spki", format: "der" });
  const jwk = publicKey.export({ format: "jwk" });
  const [algorithm, bits] = Der.parse(bytes).flatMap(Der.children).getOrThrow();
  const [oid] = Der.children(algorithm).getOrThrow();
  assert.equal(Der.oid(oid).getOrThrow(), "1.2.840.113549.1.1.1");
  const key = Der.bitString(bits).getOrThrow();
  assert.equal(key.unusedBits, 0);
  const [n, e] = Der.parse(key.bytes).flatMap(Der.children).getOrThrow();
  assert.equal(Buffer.from(Der.unsigned(n).getOrThrow()).toString("base64url"), jwk.n);
  assert.equal(Buffer.from(Der.unsigned(e).getOrThrow()).toString("base64url"), jwk.e);
  for (let end = 0; end < bytes.length; end++) assertError(Der.parse(bytes.subarray(0, end)));
});
