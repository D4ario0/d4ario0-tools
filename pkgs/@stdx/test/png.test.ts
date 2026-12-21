import { describe, expect, it } from "vite-plus/test";
import { inflateSync } from "node:zlib";
import type { AsyncResult, Result } from "@d4ario0/stdx";
import { Png } from "@d4ario0/stdx";
import * as PngPath from "@d4ario0/stdx/Encoding/Png";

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

function unwrap<T>(r: Result<T, unknown>): T {
  if (!r.ok) throw r.error;
  return r.value;
}

describe("Png", () => {
  it("is reachable from the root and its subpath", () => {
    expect(PngPath.encode).toBe(Png.encode);
  });

  it("round-trips RGBA through adaptive filters", async () => {
    const width = 37, height = 23;
    const data = new Uint8Array(width * height * 4).map((_, i) => (i * 31 + (i >> 7) * 17) & 0xff);
    const image = await png(Png.encode({ width, height, data }));
    expect(image).toMatchObject({ width, height, depth: 8, colorType: 6 });
    expect(image.rgba).toEqual(data);
  });

  it("picks the smallest bit depth for the palette", async () => {
    for (const [colors, depth] of [[2, 1], [3, 2], [16, 4], [17, 8], [256, 8]] as const) {
      const palette = Array.from({ length: colors }, (_, i) => [i, 255 - i, i, 255] as const);
      const pixels = new Uint8Array(9 * 5).map((_, i) => i % colors);
      const image = await png(Png.encodeIndexed({ width: 9, height: 5, palette, pixels }));
      expect(image.depth).toBe(depth);
      expect(image.alpha).toBeUndefined();
      pixels.forEach((index, i) => expect([...image.rgba.subarray(i * 4, i * 4 + 4)]).toEqual([index, 255 - index, index, 255]));
    }
  });

  it("reports malformed images as InvalidImage", async () => {
    const black = [0, 0, 0, 255] as const;
    for (const r of [
      Png.encode({ width: 0, height: 1, data: new Uint8Array() }),
      Png.encode({ width: 2, height: 2, data: new Uint8Array(15) }),
      Png.encodeIndexed({ width: 1, height: 1, palette: [], pixels: new Uint8Array(1) }),
      Png.encodeIndexed({ width: 1, height: 1, palette: [[0, 0, 0, 256]], pixels: new Uint8Array(1) }),
      Png.encodeIndexed({ width: 2, height: 1, palette: [black], pixels: new Uint8Array([0, 1]) }),
      Png.encodeIndexed({ width: 2, height: 1, palette: [black], pixels: new Uint8Array(1) }),
    ]) {
      const result = await r;
      expect(!result.ok && result.error._tag).toBe("Png.InvalidImage");
    }
  });
});
