import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import * as Utf16 from "@d4ario0/stdx/Encoding/Utf16";
import { Pkcs12 } from "@d4ario0/pki";
// The two implementations behind Pkcs12.deriveKey: the WebAssembly module and the TypeScript fallback.
import { deriveTs } from "../src/_internal/kdf.ts";
import { sha1, sha256 } from "../src/_internal/primitives.ts";
import * as Wasm from "../src/_internal/wasm/pkcs12-kdf/index.ts";

test("the WebAssembly module compiles synchronously in Node", () => {
  assert.equal(Wasm.available(), true);
});

test("the module and the TypeScript fallback derive the same bytes", () => {
  const purposes = ["key", "iv", "mac"] as const;
  const salts = [0, 1, 8, 63, 64, 65, 200].map(n => Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 0xff));
  const passwords = [null, "", "a", "smeg", "päss 😀", "x".repeat(40)];
  let cases = 0;
  for (const hash of ["SHA-1", "SHA-256"] as const) {
    for (const salt of salts) for (const password of passwords) for (const length of [1, 20, 21, 32, 33, 64]) {
      const purpose = purposes[cases % 3]!;
      const iterations = 1 + (cases % 3);
      const viaModule = Pkcs12.deriveKey(hash, password, { salt, purpose, iterations, length }).getOrThrow();
      const encoded = password === null ? new Uint8Array() : Utf16.encode(password + "\0", { endian: "be" });
      const viaTs = deriveTs(hash === "SHA-1" ? sha1 : sha256, encoded, salt, (cases % 3) + 1 as 1 | 2 | 3, iterations, length);
      assert.deepEqual(viaModule, viaTs, `${hash} salt ${salt.length} password ${JSON.stringify(password)} length ${length}`);
      cases++;
    }
  }
  assert.equal(cases, 2 * 7 * 6 * 6);
});

test("successive derivations do not affect each other", () => {
  Pkcs12.deriveKey("SHA-256", "hunter2", { salt: new Uint8Array(16).fill(9), purpose: "mac", iterations: 3, length: 32 }).getOrThrow();
  const derived = Wasm.derive("SHA-1", Utf16.encode("pw\0", { endian: "be" }), new Uint8Array(8), 1, 1, 24);
  assert.equal(derived?.length, 24);
  // Later calls with other arguments still match TypeScript: nothing carries over between calls.
  assert.deepEqual(Wasm.derive("SHA-1", new Uint8Array(), new Uint8Array(0), 2, 2, 8),
    deriveTs(sha1, new Uint8Array(), new Uint8Array(0), 2, 2, 8));
});
