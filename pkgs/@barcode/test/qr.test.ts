import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import { inflateSync } from "node:zlib";
import { Panic, Url, type AsyncResult, type Compression, type Result } from "@d4ario0/stdx";
import { Base45, Code128, Qr, Renderer } from "@d4ario0/barcode";
import { Qr as QrPath, qrReader, type Image, type Matrix } from "@d4ario0/barcode/qr";
import { png, svg, terminal, type SvgOptions } from "@d4ario0/barcode/renderer";
import { rasterizeSvg } from "./support/svg.ts";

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

const image = async (r: AsyncResult<Uint8Array, unknown>) => readPng(unwrap(await r));

/** Draw a matrix as RGBA at `scale` px per module with a 4-module quiet zone. */
const rasterize = (matrix: Matrix, scale = 4): Image => {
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

const { read: decode } = (await qrReader()).getOrThrow();
const photo = { effort: Infinity, timeLimit: Infinity };
/** A drawing of one dark module, for checking renderer options on their own. */
const dot: Renderer.Drawing = { modules: [[true]], finders: [], guards: [], text: [] };

describe("Qr", () => {
  it("is the same class from the root and its subpath", () => {
    expect(QrPath).toBe(Qr);
    expect(Renderer.svg).toBe(svg);
  });

  it("encodes a version 1 symbol without quiet zone", () => {
    const qr = Qr.make("HELLO WORLD");
    expect(qr).toMatchObject({ format: "qr_code", text: "HELLO WORLD", version: 1, recovery: "M" });
    expect(qr.modules).toHaveLength(21);
    expect(qr.modules.every(row => row.length === 21)).toBe(true);
    expect(qr.modules[0]!.slice(0, 8)).toEqual([true, true, true, true, true, true, true, false]);
    expectTypeOf(Qr.make("x")).toEqualTypeOf<Qr>();
  });

  it("reports the version and mask it used", () => {
    expect(Qr.make("x", { version: 7, mask: 3 })).toMatchObject({ version: 7, mask: 3 });
    const chosen = Qr.make("https://example.com");
    expect(Qr.make("https://example.com", { mask: chosen.mask as 0 }).modules).toEqual(chosen.modules);
  });

  it.each([
    ["https://example.com/a?b=c", {}],
    ["Grüße, 你好 👋", { recovery: "H" }],
    [Base45.encode(new Uint8Array([0, 1, 2, 250, 251, 252])), { encoding: "alphanumeric" }],
  ] as const)("round-trips %s through decode", (text, options) => {
    expect(unwrap(decode(rasterize(Qr.make(text, options).modules)))).toBe(text);
  });

  it.each([
    ["L", 2953, 4296, 7089], ["M", 2331, 3391, 5596], ["Q", 1663, 2420, 3993], ["H", 1273, 1852, 3057],
  ] as const)("at %s holds %i bytes, %i alphanumeric characters or %i digits, and cuts the rest", (recovery, bytes, characters, digits) => {
    for (const [letter, limit] of [["x", bytes], ["A", characters], ["7", digits]] as const) {
      expect(Qr.make(letter.repeat(limit), { recovery }).text).toHaveLength(limit);
      const cut = Qr.make(letter.repeat(limit + 1), { recovery });
      expect(cut).toMatchObject({ text: letter.repeat(limit), version: 40 });
    }
  });

  it("cuts to a fixed version, and the code holds what `text` says", () => {
    const qr = Qr.make("https://example.com/a-long-path", { version: 1 });
    expect(qr).toMatchObject({ text: "https://exampl", version: 1 });
    expect(unwrap(decode(rasterize(qr.modules)))).toBe(qr.text);
    expect(Qr.make("1".repeat(1_000_000)).text).toHaveLength(5596);
    expect(Qr.make("order 12345678901234567890 ".repeat(200), { encoding: "mixed" }).text.length).toBeGreaterThan(2331);
  });

  it("never cuts inside a character", () => {
    // Version 1-M holds 14 bytes: three emoji of four bytes, and half of the fourth.
    expect(Qr.make("👋👋👋👋", { version: 1 }).text).toBe("👋👋👋");
    expect(Qr.make("éééééééé", { version: 1 }).text).toBe("ééééééé");
  });

  it("throws a Panic for options that cannot be right", () => {
    for (const options of [{ version: 0 }, { version: 1.5 }, { mask: 8 as 0 }, { recovery: "X" as "L" }, { encoding: "kanji" as "byte" }, { encoding: "numeric" }] as const)
      expect(() => Qr.make("abc", options)).toThrow(Panic);
  });

  it("reports NotFound for a blank image and InvalidImage for a malformed one", () => {
    expect(decode({ width: 64, height: 64, data: new Uint8ClampedArray(64 * 64 * 4).fill(255) }).error?._tag).toBe("Barcode.NotFound");
    expect(decode({ width: 64, height: 64, data: new Uint8ClampedArray(10) }).error?._tag).toBe("Barcode.InvalidImage");
  });

  it("hands plain data to a custom renderer and returns what it returns", () => {
    const corners = Qr.make("HELLO").render({ render: drawing => drawing.finders.map(f => [f.corner, f.x, f.y]) });
    expect(corners).toEqual([["topLeft", 0, 0], ["topRight", 14, 0], ["bottomLeft", 0, 14]]);
  });
});

describe("svg", () => {
  const qr = Qr.make("HELLO");

  it("draws the quiet zone, an escaped title and no background when transparent", () => {
    const text = qr.render(svg({ moduleSize: 2, title: "a<b", background: "transparent" }));
    expect(text).toContain('viewBox="0 0 29 29"');
    expect(text).toContain('width="58"');
    expect(text).toContain("<title>a&lt;b</title>");
    expect(text).not.toContain("<rect");
    expect(text).toMatch(/<path d="M4 4h7v1h-7z/);
    expect(text).toContain("crispEdges");
  });

  it("escapes attribute values", () => {
    const text = qr.render(svg({ color: '"><script>', corners: { color: '"><script>' } }));
    expect(text).not.toContain("<script>");
  });

  it("fits size, quiet zone included", () => {
    const text = qr.render(svg({ size: 200 }));
    expect(text).toContain('width="200"');
    expect(text).toContain('height="200"');
  });

  const styles: [string, SvgOptions][] = [
    ["default", {}],
    ["round dots", { dots: "round" }],
    ["square colored corners", { corners: { color: "#a00" } }],
    ["round corners", { corners: { shape: "round" } }],
    ["everything round", { dots: "round", corners: { shape: "round", topLeft: { shape: "round", color: "#a00" } } }],
  ];
  it.each(styles)("%s can be read back at every size", (_name, options) => {
    for (const [value, scale] of [["https://example.com", 8], ["https://example.com/" + "a".repeat(200), 6]] as const) {
      const text = Qr.make(value, { recovery: "H" }).render(svg(options));
      expect(unwrap(decode(rasterizeSvg(text, scale), photo))).toBe(value);
    }
  });

  it("draws the same modules when only the corners are split off", () => {
    const pixels = (options: SvgOptions) => rasterizeSvg(qr.render(svg(options)), 2).data;
    expect(pixels({ corners: { shape: "square" } })).toEqual(pixels({}));
  });

  it("lets a named corner override the shared style", () => {
    const text = qr.render(svg({ corners: { color: "#00f", topRight: { color: "#f00" } } }));
    expect([...text.matchAll(/fill="(#[0-9a-f]+)" fill-rule/g)].map(m => m[1])).toEqual(["#00f", "#f00", "#00f"]);
  });

  it("throws a Panic for options it cannot draw", () => {
    const cases: [SvgOptions, string][] = [
      [{ moduleSize: 0 }, "moduleSize"], [{ size: Number.NaN }, "size"], [{ size: 10, moduleSize: 1 }, "size"],
      [{ quietZone: -1 }, "quietZone"], [{ dots: "star" as "round" }, "dots"],
      [{ corners: { topLeft: { shape: "star" as "round" } } }, "corner"],
    ];
    for (const [options, option] of cases) {
      expect(() => qr.render(svg(options))).toThrow(Panic);
      expect(() => qr.render(svg(options))).toThrow(option);
    }
    expect(() => svg().render({ ...dot, modules: [[true], [true, false]] })).toThrow("rectangle");
  });

  it("draws any title, since it can come from a user", () => {
    expect(qr.render(svg({ title: "a\u0000b\ud800\uffff" }))).toContain("<title>a b\ufffd </title>");
  });
});

describe("png", () => {
  it("renders a 1-bit PNG that decodes back to the text", async () => {
    const qr = Qr.make("https://example.com/png");
    const r = qr.render(png({ moduleSize: 3 }));
    expectTypeOf(r).toEqualTypeOf<AsyncResult<Uint8Array<ArrayBuffer>, Compression.UnsupportedFormatError>>();
    const out = await image(r);
    expect(out).toMatchObject({ width: (qr.modules.length + 8) * 3, depth: 1, colorType: 3 });
    expect(out.chunks).toEqual(["IHDR", "PLTE", "IDAT", "IEND"]);
    expect(unwrap(decode({ width: out.width, height: out.height, data: out.rgba }))).toBe("https://example.com/png");
  });

  it("writes colors and a transparent background to the palette", async () => {
    const out = await image(png({ color: "#1a3", background: "transparent", quietZone: 1 }).render(dot));
    expect([...out.palette!]).toEqual([0x11, 0xaa, 0x33, 0x11, 0xaa, 0x33]);
    expect([...out.alpha!]).toEqual([0]);
    const half = await image(png({ color: "#00000080" }).render(dot));
    expect([...half.alpha!]).toEqual([255, 0x80]);
  });

  it("rejects with a Panic for options it cannot draw", async () => {
    for (const [options, option] of [
      [{ moduleSize: 2.5 }, "moduleSize"], [{ moduleSize: 1e6 }, "limit"], [{ color: "red" }, "color"], [{ background: "rgb(0 0 0)" }, "background"],
    ] as const) {
      const drawing = async () => png(options).render(dot);
      await expect(drawing()).rejects.toThrow(Panic);
      await expect(drawing()).rejects.toThrow(option);
    }
  });

  it("makes data URLs with std Url.dataUrl", async () => {
    const qr = Qr.make("x");
    expect(Url.dataUrl("image/svg+xml", qr.render(svg()))).toMatch(/^data:image\/svg\+xml,%3Csvg%20xmlns/);
    expect(Url.dataUrl("image/png", unwrap(await qr.render(png())))).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
  });
});

describe("terminal", () => {
  /** Turn the block characters back into modules; `on` is the state of a drawn half. */
  const read = (text: string, on: boolean): Matrix => text.split("\n").flatMap(line => [
    [...line].map(c => (c === "█" || c === "▀") === on),
    [...line].map(c => (c === "█" || c === "▄") === on),
  ]);

  it("can be read back, on dark and light terminals", () => {
    const qr = Qr.make("https://example.com");
    const dark = qr.render(terminal());
    expect(dark.split("\n")).toHaveLength(Math.ceil((qr.modules.length + 8) / 2));
    expect(unwrap(decode(rasterize(read(dark, false).slice(0, qr.modules.length + 8)), photo))).toBe("https://example.com");
    expect(unwrap(decode(rasterize(read(qr.render(terminal({ invert: true })), true)), photo))).toBe("https://example.com");
  });

  it("draws barcodes as bars and reports invalid options", () => {
    const code = unwrap(Code128.make("Hello"));
    const lines = code.render(terminal({ barHeight: 4, quietZone: 0, invert: true })).split("\n");
    expect(lines).toHaveLength(2);
    expect([...lines[0]!].map(c => c === "█")).toEqual([...code.modules[0]!]);
    expect(() => code.render(terminal({ barHeight: 0 }))).toThrow("barHeight");
    expect(() => code.render(terminal({ quietZone: 0.5 }))).toThrow("quietZone");
  });
});
