import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import { inflateSync } from "node:zlib";
import { isPanic, Url, type AsyncResult, type Compression, type Result } from "@d4ario0/stdx";
import { Barcode, Base45, Qr } from "@d4ario0/barcode";
import * as QrPath from "@d4ario0/barcode/Qr";

interface Decoded {
  width: number;
  height: number;
  depth: number;
  colorType: number;
  chunks: string[];
  palette?: Uint8Array;
  alpha?: Uint8Array;
  /** RGBA, 4 bytes per pixel. */
  rgba: Uint8Array;
}

/** Minimal PNG reader for what Png writes: 8-bit RGBA or 1/2/4/8-bit indexed, non-interlaced. */
const readPng = (bytes: Uint8Array): Decoded => {
  expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: string[] = [];
  const idat: Uint8Array[] = [];
  let header: Uint8Array = new Uint8Array();
  let palette: Uint8Array | undefined;
  let alpha: Uint8Array | undefined;
  for (let at = 8; at < bytes.length;) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const data = bytes.subarray(at + 8, at + 8 + length);
    chunks.push(type);
    if (type === "IHDR") header = data;
    if (type === "PLTE") palette = data;
    if (type === "tRNS") alpha = data;
    if (type === "IDAT") idat.push(data);
    at += 12 + length;
  }
  const hv = new DataView(header.buffer, header.byteOffset);
  const width = hv.getUint32(0), height = hv.getUint32(4), depth = header[8]!, colorType = header[9]!;
  const raw = new Uint8Array(inflateSync(Buffer.concat(idat)));
  const bpp = colorType === 6 ? 4 : 1;
  const stride = Math.ceil((width * (colorType === 6 ? 32 : depth)) / 8);
  const lines: Uint8Array[] = [];
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = raw.slice(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const prev = lines[y - 1] ?? new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp]! : 0, b = prev[i]!, c = i >= bpp ? prev[i - bpp]! : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]!;
      line[i] = (line[i]! + pred) & 0xff;
    }
    lines.push(line);
  }
  const rgba = new Uint8Array(width * height * 4);
  lines.forEach((line, y) => {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (colorType === 6) { rgba.set(line.subarray(x * 4, x * 4 + 4), o); continue; }
      const perByte = 8 / depth;
      const index = (line[Math.floor(x / perByte)]! >> (8 - depth * (1 + (x % perByte)))) & ((1 << depth) - 1);
      rgba.set([...palette!.subarray(index * 3, index * 3 + 3), alpha?.[index] ?? 255], o);
    }
  });
  return { width, height, depth, colorType, chunks, palette, alpha, rgba };
};

const png = async (r: AsyncResult<Uint8Array, unknown>) => readPng(unwrap(await r));

/** Draw a matrix as RGBA at `scale` px per module with a 4-module quiet zone. */
const rasterize = (matrix: Qr.Matrix, scale = 4): Qr.Image => {
  const side = (matrix.length + 8) * scale;
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  matrix.forEach((row, y) => row.forEach((dark, x) => {
    if (!dark) return;
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
      const i = (((y + 4) * scale + dy) * side + (x + 4) * scale + dx) * 4;
      data[i] = data[i + 1] = data[i + 2] = 0;
    }
  }));
  return { width: side, height: side, data };
};

function unwrap<T>(r: Result<T, unknown>): T {
  if (!r.ok) throw r.error;
  return r.value;
}

describe("Qr", () => {
  it("is reachable from the root and its subpath", () => {
    expect(QrPath.encode).toBe(Qr.encode);
  });

  it("encodes a version 1 symbol without quiet zone", () => {
    const matrix = unwrap(Qr.encode("HELLO WORLD"));
    expect(matrix).toHaveLength(21);
    expect(matrix.every(row => row.length === 21)).toBe(true);
    expect(matrix[0]!.slice(0, 8)).toEqual([true, true, true, true, true, true, true, false]);
    expectTypeOf(Qr.encode("x")).toEqualTypeOf<Result<Qr.Matrix, Qr.DataTooLong | Qr.InvalidInput>>();
  });

  it.each([
    ["https://example.com/a?b=c", {}],
    ["Grüße, 你好 👋", { ecc: "high" }],
    [Base45.encode(new Uint8Array([0, 1, 2, 250, 251, 252])), { encoding: "alphanumeric" }],
  ] as const)("round-trips %s through decode", (text, options) => {
    const matrix = unwrap(Qr.encode(text, options));
    expect(unwrap(Qr.decode(rasterize(matrix)))).toBe(text);
  });

  it("reports DataTooLong and InvalidInput", () => {
    const long = Qr.encode("1".repeat(8000));
    expect(!long.ok && long.error._tag).toBe("Qr.DataTooLong");
    const forced = Qr.encode("abc", { encoding: "numeric" });
    expect(!forced.ok && forced.error._tag).toBe("Qr.InvalidInput");
    const tight = Qr.encode("x".repeat(100), { version: 1 });
    expect(!tight.ok && tight.error._tag).toBe("Qr.DataTooLong");
  });

  it("reports NotFound for a blank image and InvalidImage for a malformed one", () => {
    const blank = Qr.decode({ width: 64, height: 64, data: new Uint8ClampedArray(64 * 64 * 4).fill(255) });
    expect(!blank.ok && blank.error._tag).toBe("Qr.NotFound");
    const broken = Qr.decode({ width: 64, height: 64, data: new Uint8ClampedArray(10) });
    expect(!broken.ok && broken.error._tag).toBe("Qr.InvalidImage");
  });

  it("renders SVG with quiet zone, escaped title and no background when transparent", () => {
    const matrix = unwrap(Qr.encode("HELLO"));
    const svg = Qr.toSvg(matrix, { moduleSize: 2, title: "a<b", background: "transparent" });
    expect(svg).toContain('viewBox="0 0 29 29"');
    expect(svg).toContain('width="58"');
    expect(svg).toContain("<title>a&lt;b</title>");
    expect(svg).not.toContain("<rect");
    expect(svg).toMatch(/<path d="M4 4h7v1h-7z/);
  });

  it("panics on a ragged matrix", () => {
    let thrown: unknown;
    try { Qr.toSvg([[true], [true, false]]); } catch (e) { thrown = e; }
    expect(isPanic(thrown)).toBe(true);
  });

  it("renders a 1-bit PNG that decodes back to the text", async () => {
    const matrix = unwrap(Qr.encode("https://example.com/png"));
    const r = Qr.toPng(matrix, { moduleSize: 3 });
    expectTypeOf(r).toEqualTypeOf<AsyncResult<Uint8Array<ArrayBuffer>, Compression.UnsupportedFormatError>>();
    const image = await png(r);
    expect(image).toMatchObject({ width: (matrix.length + 8) * 3, depth: 1, colorType: 3 });
    expect(image.chunks).toEqual(["IHDR", "PLTE", "IDAT", "IEND"]);
    expect(unwrap(Qr.decode({ width: image.width, height: image.height, data: image.rgba }))).toBe("https://example.com/png");
  });

  it("writes colors and a transparent background to the PNG palette", async () => {
    const image = await png(Qr.toPng([[true]], { color: "#1a3", background: "transparent", quietZone: 1 }));
    expect([...image.palette!]).toEqual([0x11, 0xaa, 0x33, 0x11, 0xaa, 0x33]);
    expect([...image.alpha!]).toEqual([0]);
    const half = await png(Qr.toPng([[true]], { color: "#00000080" }));
    expect([...half.alpha!]).toEqual([255, 0x80]);
  });

  it("panics on PNG options it cannot draw", () => {
    for (const options of [{ moduleSize: 2.5 }, { color: "red" }, { background: "rgb(0 0 0)" }]) {
      let thrown: unknown;
      try { void Qr.toPng([[true]], options); } catch (e) { thrown = e; }
      expect(isPanic(thrown)).toBe(true);
    }
  });

  it("makes data URLs with std Url.dataUrl", async () => {
    const matrix = unwrap(Qr.encode("x"));
    expect(Url.dataUrl("image/svg+xml", Qr.toSvg(matrix))).toMatch(/^data:image\/svg\+xml,%3Csvg%20xmlns/);
    expect(Url.dataUrl("image/png", unwrap(await Qr.toPng(matrix)))).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
  });
});

describe("Barcode", () => {
  const code = (value: string, options: Barcode.EncodeOptions) => unwrap(Barcode.encode(value, options));
  const modules = (value: string, options: Barcode.EncodeOptions) => code(value, options).modules;

  it("encodes retail codes to one row with guard patterns", () => {
    const ean13 = modules("400638133393", { format: "ean_13" });
    expect(ean13).toHaveLength(1);
    expect(ean13[0]).toHaveLength(95);
    expect(ean13[0]!.slice(0, 3)).toEqual([true, false, true]);
    expect(ean13[0]!.slice(-3)).toEqual([true, false, true]);
    expect(modules("4006381333931", { format: "ean_13" })).toEqual(ean13);
    expect(modules("9638507", { format: "ean_8" })[0]).toHaveLength(67);
    expect(modules("03600029145", { format: "upc_a" })[0]).toHaveLength(95);
  });

  it("reports a wrong check digit as CheckDigitMismatch", () => {
    const r = Barcode.encode("4006381333932", { format: "ean_13" });
    expect(!r.ok && r.error._tag).toBe("Barcode.CheckDigitMismatch");
    expect(!r.ok && r.error.format).toBe("ean_13");
  });

  it("encodes Code 128, GS1-128, ITF, ITF-14 and Code 39", () => {
    // Start (11) + 5 data (55) + check (11) + stop (13).
    expect(modules("Hello", { format: "code_128" })[0]).toHaveLength(90);
    for (const [value, format] of [
      ["(01)09501101530003(17)261231", "gs1_128"],
      ["123456", "itf"],
      ["1540014128876", "itf_14"],
      ["CODE-39", "code_39"],
    ] as const) {
      const row = modules(value, { format })[0]!;
      expect(row[0]).toBe(true);
      expect(row.at(-1)).toBe(true);
    }
    expect(modules("CODE-39", { format: "code_39", checkDigit: true })[0]!.length)
      .toBeGreaterThan(modules("CODE-39", { format: "code_39" })[0]!.length);
  });

  it("reports invalid input", () => {
    const letters = Barcode.encode("12ab", { format: "ean_13" });
    expect(!letters.ok && letters.error._tag).toBe("Barcode.InvalidInput");
  });

  it("returns the printed text with computed check digits, and the retail guards", () => {
    expect(code("400638133393", { format: "ean_13" })).toMatchObject({
      format: "ean_13",
      text: "4006381333931",
      guards: [[0, 3], [45, 50], [92, 95]],
    });
    expect(code("9638507", { format: "ean_8" }).text).toBe("96385074");
    expect(code("03600029145", { format: "upc_a" }).guards).toEqual([[0, 10], [45, 50], [85, 95]]);
    expect(code("12345", { format: "itf" }).text).toBe("012345");
    // The ITF-14 check digit agrees with the encoder's own validation.
    const itf14 = code("1540014128876", { format: "itf_14" });
    expect(itf14.text).toBe("15400141288763");
    expect(code(itf14.text, { format: "itf_14" }).modules).toEqual(itf14.modules);
    expect(code("CODE-39", { format: "code_39", checkDigit: true }).text).toBe("CODE-39P");
    expect(code("CODE-39", { format: "code_39" }).text).toBe("CODE-39");
    expect(code("Hello", { format: "code_128" })).toMatchObject({ text: "Hello", guards: [] });
  });

  it("renders linear symbols at barHeight without text", () => {
    const svg = Barcode.toSvg(code("9638507", { format: "ean_8" }), { barHeight: 40, quietZone: 7, moduleSize: 1, showText: false });
    expect(svg).toContain('viewBox="0 0 81 54"');
    expect(svg).toMatch(/<path d="M7 7h1v40h-1z/);
    expect(svg).not.toContain("<text");
  });

  it("extends EAN guards and splits the digits around them", () => {
    const svg = Barcode.toSvg(code("400638133393", { format: "ean_13" }), { barHeight: 40, quietZone: 11, moduleSize: 1 });
    // 11 + 40 bars + 2 gap + 7 text + 11.
    expect(svg).toContain('viewBox="0 0 117 71"');
    expect(svg).toMatch(/<path d="M11 11h1v45h-1zM13 11h1v45h-1zM17 11h2v40h-2z/);
    const texts = [...svg.matchAll(/<text[^>]* x="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].map(m => [m[1], m[2]]);
    expect(texts).toEqual([["5", "4"], ["35", "006381"], ["82", "333931"]]);
  });

  it("frames ITF-14 with bearer bars by default", () => {
    const itf14 = code("1540014128876", { format: "itf_14" });
    const svg = Barcode.toSvg(itf14, { barHeight: 30, quietZone: 10, moduleSize: 1 });
    const cols = itf14.modules[0]!.length;
    const outer = cols + 2 * 10 + 2 * 5;
    expect(svg).toContain(`viewBox="0 0 ${outer} ${5 + 30 + 5 + 2 + 7 + 2}"`);
    expect(svg).toContain(`M0 0h${outer}v5h-${outer}z`);
    expect(Barcode.toSvg(itf14, { bearers: false })).not.toContain(`h${outer}v5`);
  });

  it("escapes text and drops control characters", () => {
    const svg = Barcode.toSvg(code("a<b\tc", { format: "code_128" }));
    expect(svg).toContain(">a&lt;b c</text>");
  });

  it("widens the canvas when the text is wider than the symbol", () => {
    const svg = Barcode.toSvg(code("123456", { format: "itf" }), { quietZone: 0, moduleSize: 1 });
    const width = Number(/viewBox="0 0 (\d+)/.exec(svg)![1]);
    expect(width).toBeGreaterThanOrEqual(6 * 6 - 1);
  });

  it("renders PNG with the same geometry as SVG", async () => {
    const ean = code("400638133393", { format: "ean_13" });
    const options = { barHeight: 40, moduleSize: 2 };
    const image = await png(Barcode.toPng(ean, options));
    expect([image.width, image.height]).toEqual([117 * 2, 71 * 2]);
    const dark = (x: number, y: number) => image.rgba[(y * image.width + x) * 4] === 0;
    // Start guard reaches into the text band, a data bar does not.
    expect(dark(11 * 2, 54 * 2)).toBe(true);
    expect(dark(17 * 2, 54 * 2)).toBe(false);
    // Some text pixels are drawn under the bars.
    const textRow = Array.from({ length: image.width }, (_, x) => dark(x, 57 * 2));
    expect(textRow.some(Boolean)).toBe(true);
  });
});
