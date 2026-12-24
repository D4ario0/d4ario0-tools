// The WebAssembly QR reader (pkgs/_wasm-helpers/qr). The photos are fetched with `pnpm vectors:qr`
// and skipped when absent. Their recorded results come from the TypeScript decoder it was ported from.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, it } from "vite-plus/test";
import { Qr, qrReader, type Image, type Matrix } from "@d4ario0/barcode/qr";
import { drawSymbol, matGet } from "../src/_internal/qr/bitmap.ts";
import { rsCached, rsEcc } from "../src/_internal/qr/reed-solomon.ts";
import { capacity } from "../src/_internal/qr/tables.ts";
import { random } from "./support/distort.ts";
import { decodeJPEGLuma } from "./support/jpg.ts";
import { decodePNG, decodePNGLuma } from "./support/png.ts";

const here = (path: string) => new URL(path, import.meta.url);
const everything = { effort: Infinity, timeLimit: Infinity };
const reader = (await qrReader()).getOrThrow();
const read = (image: Image, options: Parameters<typeof reader.read>[1] = everything) => {
  const result = reader.read(image, options);
  return result.ok ? result.value : null;
};

const fill = (width: number, height: number, value: (i: number) => number): Image => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.fill(value(i), 4 * i, 4 * i + 4);
  return { width, height, data };
};
const draw = (modules: Matrix, scale = 4, margin = 4): Image => {
  const side = (modules.length + 2 * margin) * scale;
  const at = (i: number) => Math.floor(i / scale) - margin;
  return fill(side, side, i => (modules[at(Math.floor(i / side))]?.[at(i % side)] ? 0 : 255));
};
const good = draw(Qr.make("still works").getOrThrow().modules);

describe("BoofCV decoding set (committed)", () => {
  const dir = here("./fixtures/qr-decoding/");
  const files = readdirSync(dir).filter(f => f.endsWith(".png")).sort();
  it("has the 26 symbols", () => assert.equal(files.length, 26));
  it.each(files)("%s", file => {
    const image = decodePNG(new Uint8Array(readFileSync(new URL(file, dir))));
    const expected = readFileSync(new URL(file.replace(/\.png$/, ".txt"), dir), "utf8");
    // The symbols carry CRLF line breaks and a final one; the .txt files store LF and drop the last.
    const text = (s: string | null) => s?.replaceAll("\r\n", "\n").replace(/\n$/, "");
    assert.equal(text(read(image, {})), text(expected));
  });
});

describe.skipIf(!existsSync(here("./vectors/COMMIT")))("BoofCV detection photos (pnpm vectors:qr)", () => {
  const golden = JSON.parse(readFileSync(here("./fixtures/qr-detection-golden.json"), "utf8")) as Record<string, string | null>;
  const root = here("./vectors/boofcv-v3/detection/");
  it("has a result for each of the 536 photos, as in upstream's table", () => {
    const { decoded } = JSON.parse(readFileSync(here("./fixtures/qr-detection-expected.json"), "utf8")) as
      { decoded: Record<string, Record<string, string[]>> };
    assert.equal(Object.keys(golden).length, 536);
    for (const [key, text] of Object.entries(golden)) {
      const [category, file] = key.split("/") as [string, string];
      const expected = decoded[category]?.[file];
      assert.ok(expected ? text !== null && expected.includes(text) : text === null, key);
    }
  });
  it.each([...new Set(Object.keys(golden).map(key => key.split("/")[0]!))])("%s", category => {
    for (const [key, expected] of Object.entries(golden).filter(([key]) => key.startsWith(`${category}/`))) {
      const bytes = new Uint8Array(readFileSync(new URL(key, root)));
      const { width, height, data } = key.endsWith(".png") ? decodePNGLuma(bytes) : decodeJPEGLuma(bytes);
      const rgb = new Uint8Array(width * height * 3);
      for (let i = 0; i < width * height; i++) rgb.fill(data[i]!, 3 * i, 3 * i + 3);
      assert.equal(read({ width, height, data: rgb }), expected, key);
    }
  }, 600_000);
});

describe("segments", () => {
  /** A version 5-L code, which has a single block, with these bit fields as its data. */
  const code = (fields: readonly (readonly [value: number, bits: number])[]): Image => {
    const [version, level] = [5, "low"] as const;
    const { words, blockLen } = capacity(version, level);
    const bits = fields.map(([value, count]) => value.toString(2).padStart(count, "0")).join("").padEnd(blockLen * 8, "0");
    const data = Uint8Array.from({ length: blockLen }, (_, i) => parseInt(bits.slice(8 * i, 8 * i + 8), 2));
    const { gen, mul32 } = rsCached(words);
    const { symbol } = drawSymbol(version, level, Uint8Array.of(...data, ...rsEcc(data, gen, mul32)));
    return draw(Array.from({ length: symbol.size }, (_, y) => Array.from({ length: symbol.size }, (_, x) => matGet(symbol, x, y) === 1)));
  };
  const eci = (id: number) => [[7, 4], [id, 8]] as const;
  const bytes = (...values: number[]) => [[4, 4], [values.length, 8], ...values.map(v => [v, 8] as const)] as const;

  it.each([
    ["UTF-8 without an ECI", [...bytes(0xc3, 0xa9)], "é"],
    ["Latin-1", [...eci(3), ...bytes(0xe9)], "é"],
    ["Shift JIS", [...eci(20), ...bytes(0x93, 0xfa, 0x96, 0x7b)], "日本"],
    ["UTF-16BE", [...eci(25), ...bytes(0x65, 0xe5)], "日"],
    ["an ECI number of two bytes", [[7, 4], [0x8000 | 28, 16], ...bytes(0xa4, 0xe9)], "日"],
    ["an ECI number of three bytes", [[7, 4], [0xc00000 | 26, 24], ...bytes(0x41)], "A"],
    ["a new ECI between segments", [...eci(3), ...bytes(0xe9), ...eci(26), ...bytes(0xc3, 0xa9)], "éé"],
    ["an ECI that stays on after digits", [...eci(3), [1, 4], [4, 10], [7, 10], [8, 4], ...bytes(0xe9)], "0078é"],
    ["a character split between segments", [...bytes(0xc3), ...bytes(0xa9)], "\ufffd\ufffd"],
    ["a byte order mark", [...bytes(0xef, 0xbb, 0xbf, 0x41)], "A"],
    ["letters", [[2, 4], [3, 9], [10 * 45 + 11, 11], [44, 6]], "AB:"],
    ["an empty code", [], ""],
  ] as const)("reads %s", (_, fields, text) => assert.equal(read(code(fields)), text));

  it.each([
    ["an unknown ECI", [...eci(12), ...bytes(0x41)]],
    ["an ECI no runtime has (ibm437)", [...eci(2), ...bytes(0x41)]],
    ["an ECI that is out of range", [[7, 4], [0xc00000 | 999_999, 24], ...bytes(0x41)]],
    ["an unsupported mode (kanji)", [[8, 4], [1, 8], [0, 13]]],
    ["three digits over 999", [[1, 4], [3, 10], [1000, 10]]],
    ["a letter pair over 2024", [[2, 4], [2, 9], [2025, 11]]],
    ["a length past the end", [[4, 4], [255, 8]]],
  ] as const)("does not read %s", (_, fields) => {
    assert.equal(read(code(fields)), null);
    assert.equal(read(good), "still works");
  });

  it("reads the longest texts", () => {
    for (const text of ["7".repeat(7089), "A".repeat(4296), "x".repeat(2953)])
      assert.equal(read(draw(Qr.make(text, { recovery: "L" }).getOrThrow().modules, 3)), text);
  });
});

describe("images without a code", () => {
  const next = random(1);
  const noise = (width: number, height: number, levels = 256) =>
    fill(width, height, () => Math.floor(next() * levels) * (255 / (levels - 1)));
  // More finder candidates than the reader has room for (one per 7x7 cell). That is a miss.
  const finders = fill(97, 96, i => (Number("01000101"[(i % 97) % 8]) ^ Number("0100010111"[Math.floor(i / 97) % 10]) ? 255 : 0));
  it.each<[string, () => Image]>([
    ["black", () => fill(640, 480, () => 0)],
    ["white", () => fill(640, 480, () => 255)],
    ["noise", () => noise(640, 480)],
    ["black and white noise", () => noise(641, 479, 2)],
    ["wall-to-wall finder patterns", () => finders],
    ["one pixel", () => fill(1, 1, () => 0)],
    ["one row", () => noise(4096, 1)],
    ["one column", () => noise(1, 4096)],
    ["the largest image", () => fill(4096, 4096, i => (i % 7) * 40)],
  ])("%s, then a good one", (_, image) => {
    assert.equal(read(image(), { effort: 200, timeLimit: Infinity }), null);
    assert.equal(read(good), "still works");
  });

  it("every small size", () => {
    for (let width = 1; width <= 48; width++) for (let height = 1; height <= 48; height++)
      assert.equal(read(noise(width, height, 2)), null, `${width}x${height}`);
    assert.equal(read(good), "still works");
  });

  it.each([
    ["no pixels", { width: 0, height: 0, data: new Uint8Array(0) }],
    ["a size that is not whole", { width: 1.5, height: 2, data: new Uint8Array(12) }],
    ["too many pixels", { width: 4097, height: 1, data: new Uint8Array(4097 * 4) }],
    ["too little data", { width: 10, height: 10, data: new Uint8Array(399) }],
    ["no data", { width: 10, height: 10, data: undefined as unknown as Uint8Array }],
  ])("%s is an InvalidImage", (_, image) => {
    const result = reader.read(image);
    assert.ok(!result.ok && result.error._tag === "Barcode.InvalidImage");
    assert.equal(read(good), "still works");
  });
});

describe("loading", () => {
  it("takes a precompiled module, for Cloudflare Workers", async () => {
    const module = await WebAssembly.compile(readFileSync(new URL(import.meta.resolve("@d4ario0/barcode/qr.wasm"))));
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    assert.equal((await qrReader({ module })).getOrThrow().read(good).getOrThrow(), "still works");
  });
});

describe("options", () => {
  // A code whose decoy finders make the first attempts fail.
  const hard = (() => {
    const { width, height, data } = draw(Qr.make("needs a retry").getOrThrow().modules, 6, 30);
    const pixels = data.slice();
    const finder = (left: number, top: number) => {
      for (let y = 0; y < 42; y++) for (let x = 0; x < 42; x++) {
        const ring = Math.max(Math.abs(Math.floor(x / 6) - 3), Math.abs(Math.floor(y / 6) - 3));
        if (ring !== 2) pixels.fill(0, 4 * ((top + y) * width + left + x), 4 * ((top + y) * width + left + x) + 3);
      }
    };
    for (const [x, y] of [[20, 20], [110, 20], [20, 110]] as const) finder(x, y);
    return { width, height, data: pixels };
  })();
  it("retries only as often as `effort` allows", () => {
    assert.equal(read(hard, {}), null);
    assert.equal(read(hard, { effort: 1, timeLimit: Infinity }), null);
    assert.equal(read(hard), "needs a retry");
  });
  it("does not retry without time", () => assert.equal(read(hard, { effort: Infinity, timeLimit: 0 }), null));
});
