import { assertError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { Hex } from "@d4ario0/stdx/encoding";
import { Pkcs12 } from "@d4ario0/pki";

test("PKCS#12 derivation matches SHA-1 vectors and distinguishes null and empty passwords", () => {
  const salt = Buffer.from("0a58cf64530d823f", "hex");
  const options = { salt, iterations: 1, purpose: "key", length: 24 } as const;
  const derive = (password: string | null) => Pkcs12.deriveKey("SHA-1", password, options).getOrThrow();
  assert.equal(Hex.encode(derive("smeg")), "8aaae6297b6cb04642ab5b077851284eb7128f1a2a7fbca3");
  const iv = Pkcs12.deriveKey("SHA-1", "smeg", { ...options, purpose: "iv", length: 8 });
  assert.equal(Hex.encode(iv.getOrThrow()), "79993dfe048d3b76");
  assert.notDeepEqual(derive(null), derive(""));
  assertError(Pkcs12.deriveKey("SHA-1", "", { ...options, iterations: 0 }));
  assert.equal(salt.toString("hex"), "0a58cf64530d823f");
});

test("PKCS#12 SHA-256 handles Unicode and multiple digest blocks", () => {
  // OpenSSL PKCS12KDF with hexpass 007000e4007300730000 and id 3.
  const derived = Pkcs12.deriveKey("SHA-256", "päss", {
    purpose: "mac", salt: Uint8Array.of(1, 2, 3, 4), length: 48, iterations: 5,
  });
  assert.equal(Hex.encode(derived.getOrThrow()),
    "305bafa7e49cb9f5cfaf6c6d291c83793e70ca238c17f56bbd678408d94eaa71a38c8b34b0561a5c0b2b51734b3be182");
});
