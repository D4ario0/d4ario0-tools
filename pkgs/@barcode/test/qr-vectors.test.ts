// QR regression corpus from paulmillr/qr-code-vectors (Apache-2.0): python-qrcode encodings and BoofCV
// photos. The large sets are fetched with `pnpm vectors:qr` and skipped when absent.
// RECORD_QR_GOLDEN=1 rewrites test/fixtures/qr-detection-golden.json from the current decoder.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, it } from "vite-plus/test";
import { Qr } from "@d4ario0/barcode";
import { decodeJPEGLuma } from "./support/jpg.ts";
import { decodePNG, decodePNGLuma } from "./support/png.ts";

const here = (path: string) => new URL(path, import.meta.url);
const vectors = here("./vectors/");
const fetched = existsSync(here("./vectors/COMMIT"));

describe("BoofCV decoding set (committed)", () => {
  const dir = here("./fixtures/qr-decoding/");
  const files = readdirSync(dir).filter(f => f.endsWith(".png")).sort();
  it("has the 26 symbols", () => assert.equal(files.length, 26));
  for (const file of files) {
    it(file, () => {
      const image = decodePNG(new Uint8Array(readFileSync(new URL(file, dir))));
      const expected = readFileSync(new URL(file.replace(/\.png$/, ".txt"), dir), "utf8");
      // The symbols carry CRLF line breaks and a final one; the .txt files store LF and drop the last.
      const text = (s: string) => s.replaceAll("\r\n", "\n").replace(/\n$/, "");
      assert.equal(text(Qr.decode(image).getOrThrow()), text(expected));
    });
  }
});

/** python-qrcode's `print_ascii(invert=True)`: half blocks, two module rows per line, light is drawn. */
const pythonAscii = (matrix: Qr.Matrix, border: number): string => {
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

describe.skipIf(!fetched)("python-qrcode vectors (pnpm vectors:qr)", () => {
  it("encodes all 9,281 texts module for module", () => {
    const items = JSON.parse(gunzipSync(readFileSync(new URL("small-vectors.json.gz", vectors))).toString()) as
      { text: string; ecc: Qr.ErrorCorrection; out: string }[];
    assert.equal(items.length, 9281);
    for (const [i, { text, ecc, out }] of items.entries()) {
      const matrix = Qr.encode(text, { ecc }).getOrThrow();
      const border = (out.indexOf("\n") - matrix.length) / 2;
      assert.equal(pythonAscii(matrix, border), out, `vector ${i}: ${JSON.stringify(text.slice(0, 40))} ${ecc}`);
    }
  });
});

const gray = (luma: Uint8Array, pixels: number): Uint8Array => {
  const rgba = new Uint8Array(pixels * 4);
  for (let i = 0; i < pixels; i++) {
    const v = luma[i]!;
    rgba[4 * i] = v; rgba[4 * i + 1] = v; rgba[4 * i + 2] = v; rgba[4 * i + 3] = 255;
  }
  return rgba;
};

describe.skipIf(!fetched)("BoofCV detection photos at maximum effort (pnpm vectors:qr)", () => {
  const fixture = JSON.parse(readFileSync(here("./fixtures/qr-detection-expected.json"), "utf8")) as
    { decoded: Record<string, Record<string, string[]>> };
  const goldenPath = here("./fixtures/qr-detection-golden.json");
  const record = process.env.RECORD_QR_GOLDEN === "1";
  const golden: Record<string, string | null> = record || !existsSync(goldenPath) ? {} : JSON.parse(readFileSync(goldenPath, "utf8"));
  const results: Record<string, string | null> = {};

  const root = new URL("boofcv-v3/detection/", vectors);
  const categories = fetched ? readdirSync(root).filter(c => !c.includes(".")).sort() : [];
  it("visits every photo the expected table lists", () => {
    for (const [category, files] of Object.entries(fixture.decoded))
      for (const file of Object.keys(files)) assert.ok(existsSync(new URL(`${category}/${file}`, root)), `${category}/${file}`);
  });
  for (const category of categories) {
    it(category, () => {
      const dir = new URL(`${category}/`, root);
      for (const file of readdirSync(dir).filter(f => /\.(jpe?g|png)$/i.test(f)).sort()) {
        const key = `${category}/${file}`;
        // Luminance straight from the image (a JPEG's Y channel), as upstream's table was recorded,
        // expanded to gray RGBA (equal channels convert back to the same luminance).
        const bytes = new Uint8Array(readFileSync(new URL(file, dir)));
        const luma = file.endsWith(".png") ? decodePNGLuma(bytes) : decodeJPEGLuma(bytes);
        const image = { width: luma.width, height: luma.height, data: gray(luma.data, luma.width * luma.height) };
        const decoded = Qr.decode(image, { effort: Infinity, timeLimit: Infinity });
        const result = decoded.ok ? decoded.value : null;
        results[key] = result;
        const expected = fixture.decoded[category]?.[file];
        if (expected) assert.ok(result !== null && expected.includes(result), `${key}: ${JSON.stringify(result)} not in ${JSON.stringify(expected)}`);
        else assert.equal(result, null, `${key} should not decode`);
        if (!record && key in golden) assert.equal(result, golden[key], `${key} differs from the recorded result`);
      }
    }, 600_000);
  }

  it.skipIf(!record)("records the golden results", () => {
    writeFileSync(goldenPath, JSON.stringify(Object.fromEntries(Object.entries(results).sort()), null, 1) + "\n");
  });
});
