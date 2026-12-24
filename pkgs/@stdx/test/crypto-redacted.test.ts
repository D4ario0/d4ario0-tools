import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { Redacted } from "@d4ario0/stdx";
import * as Web from "@d4ario0/stdx/crypto";

const salt = new Uint8Array(16).fill(7);

test("Web.Kdf.pbkdf2 accepts a Redacted password", async () => {
  const plain = (await Web.Kdf.pbkdf2("pw", { salt, iterations: 1000 })).getOrThrow();
  const wrapped = (await Web.Kdf.pbkdf2(Redacted.make("pw"), { salt, iterations: 1000 })).getOrThrow();
  assert.deepEqual(wrapped, plain);
  const bytes = (await Web.Kdf.pbkdf2(Redacted.make(new TextEncoder().encode("pw")), { salt, iterations: 1000 })).getOrThrow();
  assert.deepEqual(bytes, plain);
});

test("Password.hash and verify accept a Redacted password", async () => {
  const record = (await Web.Password.hash(Redacted.make("hunter2"))).getOrThrow();
  assert.equal((await Web.Password.verify("hunter2", record)).getOrThrow(), true);
  assert.equal((await Web.Password.verify(Redacted.make("hunter2"), record)).getOrThrow(), true);
  assert.equal((await Web.Password.verify(Redacted.make("nope"), record)).getOrThrow(), false);
});
