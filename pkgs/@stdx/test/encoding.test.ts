import { assertOk, assertError, unwrapError } from "@d4ario0/stdx/Testing";
import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { Base64, Hex, Json, Utf8, Utf16 } from "@d4ario0/stdx";
import * as Utf16Path from "@d4ario0/stdx/Encoding/Utf16";

test("base64 roundtrip + padding", () => {
  assert.deepEqual(Base64.encode("hi?>"), "aGk/Pg==");
  const r = Base64.decodeStr("aGk/Pg==");
  assertOk(r, "hi?>");
});

test("base64 rejects garbage", () => {
  const r = Base64.decode("not base64!!");
  assert.equal(unwrapError(r)._tag, "Base64.DecodeError");
});

test("Base64.decode requires padding and zero padding bits", () => {
  assert.deepEqual(Base64.decode("AQ==").getOrThrow(), Uint8Array.of(1));
  for (const text of ["AQ", "abc", "AR==", "AQ=", "A==="]) assertError(Base64.decode(text));
});

test("base64 non-utf8 bytes -> decodeStr errs", () => {
  const r = Base64.decodeStr(Base64.encode(new Uint8Array([0xff, 0xfe])));
  assertError(r);
});

test("base64url: unpadded, url-safe alphabet", () => {
  assert.equal(Base64.encodeUrl("hi?>"), "aGk_Pg");
  const r = Base64.decodeStrUrl("aGk_Pg");
  assertOk(r, "hi?>");
  assertError(Base64.decodeUrl("aGk/Pg=="));
});

test("json", () => {
  assertOk(Json.parse('{"a":1}'));
  assertError(Json.parse("{"));
  assertError(Json.stringify(1n));
  assertError(Json.stringify(undefined));
  const cyc: any = {}; cyc.self = cyc;
  assertError(Json.stringify(cyc));
});

test("hex", () => {
  assert.equal(Hex.encode("hi"), "6869");
  assert.deepEqual(Hex.decodeStr("6869").getOrThrow(), "hi");
  assertOk(Hex.decode("DEADbeef"));
  assertError(Hex.decode("abc"));
  assertError(Hex.decode("zz"));
  assert.equal(Hex.random(8).getOrThrow().length, 16);
  assert.equal(Hex.random(70_000).getOrThrow().length, 140_000);
  assert.equal(Hex.random(0).getOrThrow(), "");
  assertError(Hex.random(-1));
});

test("utf8: encode, strict decode", () => {
  assert.deepEqual(Utf8.encode("hé😀"), new TextEncoder().encode("hé😀"));
  assert.equal(Utf8.decode(Utf8.encode("hé😀")).getOrThrow(), "hé😀");
  assert.equal(Utf8.decode(new Uint8Array()).getOrThrow(), "");
  const bad = Utf8.decode(new Uint8Array([0x61, 0xff]));
  assert.equal(unwrapError(bad)._tag, "Utf8.DecodeError");
  assertError(Utf8.decode(new Uint8Array([0xf0, 0x9f]))); // truncated
});

test("base64/hex string helpers agree with Utf8 + the byte codec", () => {
  const bytes = Utf8.encode("hé");
  assert.equal(Base64.encode("hé"), Base64.encode(bytes));
  assert.equal(Base64.encode("hé"), "aMOp");
  assert.equal(Base64.decodeStr("aMOp").getOrThrow(), "hé");
  assertError(Base64.decodeStr(Base64.encode(new Uint8Array([0xff]))));
});

test("plain encoders compose with fallible decoders using map", () => {
  const encoded: string = Base64.encode(Utf8.encode("hi"));
  assert.equal(Base64.decode(encoded).map(Hex.encode).getOrThrow(), "6869");
  assertError(Base64.decode("!").map(Hex.encode));
});

test("canonical base64url accepts only the encoder's exact output", () => {
  for (const text of ["", "YQ", "YWI", "-_8", "YWJj"])
    assert.equal(Base64.encodeUrl(Base64.decodeUrlCanonical(text).getOrThrow()), text);
  for (const text of ["YQ==", "Y Q", "YR", "YWJ", "+/8", "A"])
    assert.equal(Base64.decodeUrlCanonical(text).ok, false, text);
  assert.equal(Base64.decodeUrl("YQ==").ok, true);
});

test("Utf8.decode drops a leading BOM unless keepBom is set", () => {
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61]);
  assert.equal(Utf8.decode(bytes).getOrThrow(), "a");
  assert.equal(Utf8.decode(bytes, { keepBom: true }).getOrThrow(), "\uFEFFa");
  assertError(Utf8.decode(new Uint8Array([0xff]), { keepBom: true }));
});

test("Utf16 is reachable from the root and its subpath", () => {
  assert.equal(Utf16.decode, Utf16Path.decode);
});

test("Utf16 encodes like Node in both byte orders and round-trips", () => {
  for (const text of ["", "abc", "hé", "päss", "日本語", "😀 and 𝄞", "x".repeat(10_000)]) {
    const le = Utf16.encode(text);
    assert.deepEqual(Buffer.from(le), Buffer.from(text, "utf16le"));
    assert.deepEqual(Buffer.from(Utf16.encode(text, { endian: "be" })), Buffer.from(text, "utf16le").swap16());
    assert.equal(Utf16.decode(le).getOrThrow(), text);
    assert.equal(Utf16.decode(Utf16.encode(text, { endian: "be" }), { endian: "be" }).getOrThrow(), text);
    assert.equal(new TextDecoder("utf-16le").decode(le), text);
  }
});

test("Utf16 byte order marks: written on request, detected, dropped unless kept", () => {
  assert.deepEqual([...Utf16.encode("A", { bom: true })], [0xff, 0xfe, 0x41, 0]);
  assert.deepEqual([...Utf16.encode("A", { endian: "be", bom: true })], [0xfe, 0xff, 0, 0x41]);
  assert.equal(Utf16.decode(Utf16.encode("hé", { endian: "be", bom: true })).getOrThrow(), "hé");
  assert.equal(Utf16.decode(Utf16.encode("hé", { bom: true })).getOrThrow(), "hé");
  assert.equal(Utf16.decode(Uint8Array.of(0xfe, 0xff, 0, 0x61), { keepBom: true }).getOrThrow(), "\uFEFFa");
  assert.equal(Utf16.decode(Uint8Array.of(0xfe, 0xff, 0, 0x61), { endian: "be", keepBom: true }).getOrThrow(), "\uFEFFa");
  // An explicit byte order wins: FF FE read as big-endian is U+FFFE, which is data, not a mark.
  assert.equal(Utf16.decode(Uint8Array.of(0xff, 0xfe, 0, 0x61), { endian: "be" }).getOrThrow(), "\uFFFEa");
  assert.equal(Utf16.decode(Uint8Array.of(0x61, 0)).getOrThrow(), "a"); // no mark: little-endian
});

test("Utf16 decoding is strict; encoding replaces lone surrogates", () => {
  for (const [bytes, offset] of [
    [Uint8Array.of(0x61, 0, 0x62), 2],
    [Uint8Array.of(0, 0xd8), 0],
    [Uint8Array.of(0x61, 0, 0, 0xd8, 0x62, 0), 2],
    [Uint8Array.of(0, 0xdc), 0],
  ] as const) {
    const result = Utf16.decode(bytes);
    assertError(result);
    assert.equal(result.error._tag, "Utf16.DecodeError");
    assert.equal(result.error.offset, offset);
  }
  assert.equal(Utf16.decode(Utf16.encode("a\uD800b\uDC00")).getOrThrow(), "a\uFFFDb\uFFFD");
});

test("Utf16 reads only a view's visible range and handles long input", () => {
  const padded = new Uint8Array([9, 9, ...Utf16.encode("hi"), 9]);
  assert.equal(Utf16.decode(padded.subarray(2, 6)).getOrThrow(), "hi");
  const long = "é".repeat(300_000);
  assert.equal(Utf16.decode(Utf16.encode(long)).getOrThrow(), long);
});
