import { assertError, unwrapError } from "@d4ario0/stdx/testing";
import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import * as Base45 from "@d4ario0/barcode/base45";

// RFC 9285 section 4.3 examples.
test("RFC 9285 vectors", () => {
  assert.equal(Base45.encode("AB"), "BB8");
  assert.equal(Base45.encode("Hello!!"), "%69 VD92EX0");
  assert.equal(Base45.encode("base-45"), "UJCLQE7W581");
  assert.equal(Base45.encode("ietf!"), "QED8WEX0");
  assert.equal(Base45.decodeStr("QED8WEX0").getOrThrow(), "ietf!");
  assert.equal(Base45.decodeStr("%69 VD92EX0").getOrThrow(), "Hello!!");
});

test("roundtrip all lengths", () => {
  for (let n = 0; n < 40; n++) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 255) & 0xff);
    assert.deepEqual(Base45.decode(Base45.encode(bytes)).getOrThrow(), bytes);
  }
});

test("rejects bad length, characters, overflow", () => {
  for (const bad of ["A", "ab8", "BB!", "GGW", "::"]) {
    const r = Base45.decode(bad);
    assert.equal(unwrapError(r)._tag, "Base45.DecodeError", bad);
  }
});

test("decodeStr rejects invalid UTF-8", () => {
  assertError(Base45.decodeStr(Base45.encode(new Uint8Array([0xff, 0xfe]))));
});
