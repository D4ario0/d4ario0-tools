import { assertError, assertOk } from "@d4ario0/stdx/Testing";
import assert from "node:assert/strict";
import { onTestFinished, test } from "vite-plus/test";
import { Base64, Bytes, Hex, Random } from "@d4ario0/stdx";
import * as C from "../src/_internal/codec.ts";

type Native = {
  fromBase64?: (s: string, o?: object) => Uint8Array;
  fromHex?: (s: string) => Uint8Array;
};
const ctor = Uint8Array as unknown as Native;
const proto = Uint8Array.prototype as unknown as { toBase64?: Function; toHex?: Function };
const hasNative = typeof ctor.fromBase64 === "function" && typeof proto.toHex === "function";

const outcome = (f: () => unknown) => {
  try {
    const v = f();
    return v instanceof Uint8Array ? `ok:${[...v]}` : `ok:${String(v)}`;
  } catch (e) {
    return `err:${(e as Error).constructor.name}`;
  }
};

test.skipIf(!hasNative)("fallback matches the native Uint8Array base64/hex methods", () => {
  const rng = Random.withSeed(42);
  const int = (n: number) => rng.nextIntBetween(0, n, { halfOpen: true }).getOrThrow();
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/-_= \n\t!é";
  const hex = "0123456789abcdefABCDEFxg ";
  for (let k = 0; k < 20_000; k++) {
    const s = Array.from({ length: int(14) }, () => chars[int(chars.length)]).join("");
    for (const alphabet of ["base64", "base64url"] as const) {
      for (const lastChunkHandling of ["strict", "loose"] as const) {
        const o = { alphabet, lastChunkHandling };
        assert.equal(outcome(() => C.decodeBase64Fallback(s, o)), outcome(() => ctor.fromBase64!(s, o)), JSON.stringify([s, o]));
      }
    }
    const h = Array.from({ length: int(8) }, () => hex[int(hex.length)]).join("");
    assert.equal(outcome(() => C.decodeHexFallback(h)), outcome(() => ctor.fromHex!(h)), JSON.stringify(h));
    const bytes = new Uint8Array(Array.from({ length: int(20) }, () => int(256)));
    for (const alphabet of ["base64", "base64url"] as const) {
      for (const omitPadding of [false, true]) {
        assert.equal(C.encodeBase64Fallback(bytes, { alphabet, omitPadding }), proto.toBase64!.call(bytes, { alphabet, omitPadding }));
      }
    }
    assert.equal(C.encodeHexFallback(bytes), proto.toHex!.call(bytes));
  }
});

test("Base64, Hex and Bytes work without the native methods", () => {
  const saved = {
    fromBase64: Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64"),
    fromHex: Object.getOwnPropertyDescriptor(Uint8Array, "fromHex"),
    toBase64: Object.getOwnPropertyDescriptor(Uint8Array.prototype, "toBase64"),
    toHex: Object.getOwnPropertyDescriptor(Uint8Array.prototype, "toHex"),
  };
  onTestFinished(() => {
    if (saved.fromBase64) Object.defineProperty(Uint8Array, "fromBase64", saved.fromBase64);
    if (saved.fromHex) Object.defineProperty(Uint8Array, "fromHex", saved.fromHex);
    if (saved.toBase64) Object.defineProperty(Uint8Array.prototype, "toBase64", saved.toBase64);
    if (saved.toHex) Object.defineProperty(Uint8Array.prototype, "toHex", saved.toHex);
  });
  delete (Uint8Array as unknown as Native).fromBase64;
  delete (Uint8Array as unknown as Native).fromHex;
  delete (Uint8Array.prototype as unknown as { toBase64?: unknown }).toBase64;
  delete (Uint8Array.prototype as unknown as { toHex?: unknown }).toHex;
  assert.equal(typeof proto.toBase64, "undefined");

  assert.equal(Base64.encode("hi?>"), "aGk/Pg==");
  assertOk(Base64.decodeStr("aGk/Pg=="), "hi?>");
  assertError(Base64.decode("aGk/Pg"));
  assert.equal(Base64.encodeUrl("hi?>"), "aGk_Pg");
  assertOk(Base64.decodeStrUrl("aGk_Pg"), "hi?>");
  assert.equal(Hex.encode("hi"), "6869");
  assertOk(Hex.decodeStr("6869"), "hi");
  assertError(Hex.decode("abc"));
  assert.equal(Bytes.toBigInt(new Uint8Array([1, 0])), 256n);
});
