// The QR encoder against python-qrcode encodings from paulmillr/qr-code-vectors (Apache-2.0), fetched
// with `pnpm vectors:qr` and skipped when absent. The reader's photos are in qr-reader.test.ts.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, it } from "vite-plus/test";
import { Qr, type Matrix } from "@d4ario0/barcode/qr";

const vectors = new URL("./vectors/", import.meta.url);
const fetched = existsSync(new URL("COMMIT", vectors));

/** python-qrcode's `print_ascii(invert=True)`: half blocks, two module rows per line, light is drawn. */
const pythonAscii = (matrix: Matrix, border: number): string => {
  const size = matrix.length + border * 2;
  const dark = (x: number, y: number) => {
    const mx = x - border, my = y - border;
    return mx >= 0 && my >= 0 && mx < matrix.length && my < matrix.length && matrix[my]![mx]!;
  };
  let out = "";
  for (let y = 0; y < size; y += 2) {
    for (let x = 0; x < size; x++) {
      const top = !dark(x, y), bottom = y + 1 < size ? !dark(x, y + 1) : false;
      out += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
    }
    out += "\n";
  }
  return out;
};

const levels = { low: "L", medium: "M", quartile: "Q", high: "H" } as const;

describe.skipIf(!fetched)("python-qrcode vectors (pnpm vectors:qr)", () => {
  it("encodes all 9,281 texts module for module", () => {
    const items = JSON.parse(gunzipSync(readFileSync(new URL("small-vectors.json.gz", vectors))).toString()) as
      { text: string; ecc: keyof typeof levels; out: string }[];
    assert.equal(items.length, 9281);
    for (const [i, { text, ecc, out }] of items.entries()) {
      const matrix = Qr.make(text, { recovery: levels[ecc] }).getOrThrow().modules;
      const border = (out.indexOf("\n") - matrix.length) / 2;
      assert.equal(pythonAscii(matrix, border), out, `vector ${i}: ${JSON.stringify(text.slice(0, 40))} ${ecc}`);
    }
  });
});
