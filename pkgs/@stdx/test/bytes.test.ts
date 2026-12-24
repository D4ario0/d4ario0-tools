import { assertError } from "@d4ario0/stdx/testing";
import { test, describe, vi } from "vite-plus/test";
import assert from "node:assert/strict";
import { Bytes, Utf8 } from "@d4ario0/stdx";
import * as direct from "@d4ario0/stdx/bytes";

const u = (...n: number[]) => new Uint8Array(n);

describe("Bytes building", () => {
  test("concat: none, one, many; copies", () => {
    assert.equal(direct.concat, Bytes.concat);
    assert.deepEqual(Bytes.concat(), u());
    const a = u(1, 2);
    const c = Bytes.concat(a);
    assert.deepEqual(c, a);
    c[0] = 9;
    assert.equal(a[0], 1);
    assert.deepEqual(Bytes.concat(u(1), u(), u(2, 3)), u(1, 2, 3));
  });

  test("slice copies, view shares memory", () => {
    const a = u(1, 2, 3, 4);
    const s = Bytes.slice(a, 1, 3);
    s[0] = 99;
    assert.deepEqual(a, u(1, 2, 3, 4));
    assert.deepEqual(s, u(99, 3));
    const w = Bytes.view(a, 1, 3);
    w[0] = 77;
    assert.equal(a[1], 77);
    assert.deepEqual(Bytes.slice(a, -2), u(3, 4));
  });

  test("random: any length, fills, non-constant", () => {
    assert.equal(Bytes.random(0).getOrThrow().length, 0);
    assertError(Bytes.random(1.5));
    const big = Bytes.random(200_000).getOrThrow();
    assert.equal(big.length, 200_000);
    // every 65536 block must have been filled (an unfilled tail would be all zeros)
    for (const off of [0, 65536, 131072, 196608])
      assert.ok(big.subarray(off, off + 1000).some((b) => b !== 0), `block at ${off}`);
    assert.notDeepEqual(Bytes.random(16).getOrThrow(), Bytes.random(16).getOrThrow());
    assertError(Bytes.random(-1));
  });

  test("results are plain-ArrayBuffer Bytes, usable with WebCrypto", async () => {
    const key = Bytes.random(32).getOrThrow();
    const data = Bytes.concat(new TextEncoder().encode("x"), key);
    const digest = await crypto.subtle.digest("SHA-256", data);
    assert.equal(digest.byteLength, 32);
    const copy = Bytes.slice(data, 1);
    assert.ok(Bytes.equals(copy, key));
    await crypto.subtle.digest("SHA-256", copy);
  });
});

describe("Bytes comparing", () => {
  test("equals", () => {
    assert.ok(Bytes.equals(u(), u()));
    assert.ok(Bytes.equals(u(1, 2), u(1, 2)));
    assert.ok(!Bytes.equals(u(1, 2), u(1, 3)));
    assert.ok(!Bytes.equals(u(1, 2), u(1)));
  });

  test("equalsConstantTime agrees with equals on every case", () => {
    const cases = [u(), u(0), u(1, 2, 3), u(1, 2, 4), u(255, 255), u(1, 2)];
    for (const a of cases) for (const b of cases)
      assert.equal(Bytes.equalsConstantTime(a, b), Bytes.equals(a, b));
    const x = Bytes.random(64).getOrThrow();
    for (let i = 0; i < 64; i++) { // a difference at any position is detected
      const y = new Uint8Array(x);
      y[i] = x[i]! ^ 1;
      assert.equal(Bytes.equalsConstantTime(x, y), false);
    }
  });

  test("compare is lexicographic by unsigned value and sorts", () => {
    assert.equal(Bytes.compare(u(1, 2), u(1, 3)), -1);
    assert.equal(Bytes.compare(u(1, 3), u(1, 2)), 1);
    assert.equal(Bytes.compare(u(1, 2), u(1, 2)), 0);
    assert.equal(Bytes.compare(u(1), u(1, 0)), -1); // prefix sorts first
    assert.equal(Bytes.compare(u(), u(0)), -1);
    assert.equal(Bytes.compare(u(255), u(1)), 1); // unsigned, not signed
    const sorted = [u(2), u(1, 9), u(1), u(0, 255)].sort(Bytes.compare);
    assert.deepEqual(sorted, [u(0, 255), u(1), u(1, 9), u(2)]);
  });
});

describe("Bytes searching", () => {
  test("startsWith / endsWith", () => {
    assert.ok(Bytes.startsWith(u(1, 2, 3), u(1, 2)));
    assert.ok(Bytes.startsWith(u(1), u()));
    assert.ok(!Bytes.startsWith(u(1), u(1, 2)));
    assert.ok(!Bytes.startsWith(u(1, 2, 3), u(2)));
    assert.ok(Bytes.endsWith(u(1, 2, 3), u(2, 3)));
    assert.ok(Bytes.endsWith(u(1), u()));
    assert.ok(!Bytes.endsWith(u(3), u(2, 3)));
    assert.ok(!Bytes.endsWith(u(1, 2, 3), u(2)));
  });

  test("indexOf: overlaps, ends, from, empty, absent", () => {
    assert.equal(Bytes.indexOf(u(1, 2, 1, 2, 3), u(1, 2, 3)), 2);
    assert.equal(Bytes.indexOf(u(1, 1, 1, 2), u(1, 1, 2)), 1);
    assert.equal(Bytes.indexOf(u(1, 2, 3), u(3)), 2);
    assert.equal(Bytes.indexOf(u(1, 2, 3), u(2, 3)), 1);
    assert.equal(Bytes.indexOf(u(1, 2, 3), u(3, 4)), undefined);
    assert.equal(Bytes.indexOf(u(1, 2, 3), u(4)), undefined);
    assert.equal(Bytes.indexOf(u(), u(1)), undefined);
    assert.equal(Bytes.indexOf(u(1, 2, 1, 2), u(1, 2), 1), 2);
    assert.equal(Bytes.indexOf(u(1, 2, 1, 2), u(1, 2), -2), 2);
    assert.equal(Bytes.indexOf(u(1, 2, 3), u(), 1), 1);
    assert.equal(Bytes.indexOf(u(1, 2, 3), u(), 99), 3);
    assert.equal(Bytes.indexOf(u(1, 2, 3), u(1), 99), undefined);
  });

  test("indexOf agrees with a brute-force oracle on random data", () => {
    const naive = (h: Uint8Array, n: Uint8Array, from: number) => {
      for (let i = from; i + n.length <= h.length; i++) {
        let ok = true;
        for (let j = 0; j < n.length; j++) if (h[i + j] !== n[j]) { ok = false; break; }
        if (ok) return i;
      }
      return undefined;
    };
    for (let t = 0; t < 300; t++) {
      const h = u(...Array.from({ length: (t * 7) % 40 }, (_, i) => (i * 31 + t) % 3));
      const n = u(...Array.from({ length: 1 + (t % 4) }, (_, i) => (i + t) % 3));
      const from = t % 5;
      assert.equal(Bytes.indexOf(h, n, from), naive(h, n, Math.min(from, h.length)), `t=${t}`);
    }
  });
});

test("host randomness failures are returned without a fallback", () => {
  const cause = Error("unavailable");
  const getter = vi.spyOn(crypto, "getRandomValues").mockImplementation(() => { throw cause; });
  try {
    assert.equal(Bytes.random(1).errorOrNull()?.cause, cause);
  } finally {
    getter.mockRestore();
  }
});

test("toBigInt reads unsigned big-endian bytes without losing precision", () => {
  assert.equal(Bytes.toBigInt(u()), 0n);
  assert.equal(Bytes.toBigInt(u(0, 1, 2)), 258n);
  assert.equal(Bytes.toBigInt(u(255, 0, 0, 0, 0, 0, 0, 1)), 0xff00000000000001n);
});

test("fromBlob reads bytes and maps read failures", async () => {
  assert.deepEqual((await Bytes.fromBlob(new Blob(["hi"]))).getOrThrow(), u(104, 105));
  const strict = await Bytes.fromBlob(new Blob([u(0xff)])).flatMap(Utf8.decode);
  assert.equal(strict.errorOrNull()?._tag, "Utf8.DecodeError");
  const broken = { arrayBuffer: () => Promise.reject(new DOMException("gone", "NotReadableError")) } as unknown as Blob;
  const error = (await Bytes.fromBlob(broken)).errorOrNull();
  assert.ok(error instanceof Bytes.BlobReadError);
  assert.equal((error.cause as DOMException).name, "NotReadableError");
});
