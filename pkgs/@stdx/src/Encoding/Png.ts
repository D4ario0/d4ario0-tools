/**
 * Encode pixels as PNG. Portable: compression uses `@d4ario0/stdx` `Compression` (the platform
 * `CompressionStream`), so it runs on the server, in Workers and in browsers without a canvas.
 *
 * {@link encode} takes RGBA pixels in the shape of `ImageData`. {@link encodeIndexed} takes a
 * palette and one index per pixel and picks the smallest bit depth, which keeps two-color images
 * such as QR codes and barcodes at 1 bit per pixel.
 *
 * @example
 * ```ts
 * import { Png, Url } from "@d4ario0/stdx";
 *
 * const png = await Png.encodeIndexed({
 *   width: 2, height: 1, palette: [[255, 255, 255, 255], [0, 0, 0, 255]], pixels: new Uint8Array([0, 1]),
 * });
 * if (png.ok) document.querySelector("img")!.src = Url.dataUrl("image/png", png.value);
 * ```
 * @module
 */
import { Result } from "../Result.ts";
import { PngInvalidImage as InvalidImage } from "./EncodingError.ts";
export { InvalidImage };
import { concat } from "../Bytes.ts";
import { crc32 } from "../Checksum.ts";
import { compress } from "../Compression.ts";
import { encode as utf8 } from "./Utf8.ts";

/**
 * RGBA pixels, row-major, 4 bytes per pixel: the shape of `ImageData`.
 * @category types
 */
export interface Image {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array | Uint8ClampedArray;
}

/**
 * A color as `[red, green, blue, alpha]`, each 0 to 255.
 * @category types
 */
export type Rgba = readonly [r: number, g: number, b: number, a: number];

/**
 * Palette pixels: `pixels[y * width + x]` indexes `palette`. Up to 256 colors.
 * @category types
 */
export interface IndexedImage {
  readonly width: number;
  readonly height: number;
  readonly palette: readonly Rgba[];
  readonly pixels: Uint8Array;
}


const SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_SIDE = 0x7fffffff;

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const head = new Uint8Array(8);
  const view = new DataView(head.buffer);
  view.setUint32(0, data.length);
  head.set(utf8(type), 4);
  const tail = new Uint8Array(4);
  new DataView(tail.buffer).setUint32(0, crc32(data, crc32(head.subarray(4))));
  return concat(head, data, tail);
};

const header = (width: number, height: number, depth: number, colorType: number): Uint8Array => {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  data[8] = depth;
  data[9] = colorType;
  // Bytes 10 to 12: deflate, adaptive filtering, no interlace.
  return chunk("IHDR", data);
};

const file = (ihdr: Uint8Array, extra: readonly Uint8Array[], raw: Uint8Array) =>
  compress(raw, "deflate").map((idat) =>
    concat(SIGNATURE, ihdr, ...extra, chunk("IDAT", idat), chunk("IEND", new Uint8Array())),
  );

const checkSize = (op: string, width: number, height: number) => {
  for (const [label, v] of [
    ["width", width],
    ["height", height],
  ] as const) {
    if (!Number.isInteger(v) || v < 1 || v > MAX_SIDE) {
      return Result.error(
        new InvalidImage({
          message: `${op}: ${label} must be an integer from 1 to ${MAX_SIDE}, got ${v}`,
        }),
      );
    }
  }
  return Result.ok();
};

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c;
  const pa = Math.abs(p - a),
    pb = Math.abs(p - b),
    pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/**
 * Filter each RGBA row with the filter whose output has the smallest sum of absolute values,
 * the heuristic the PNG spec suggests for truecolor images.
 */
const filterRows = (data: ArrayLike<number>, width: number, height: number): Uint8Array => {
  const stride = width * 4;
  const out = new Uint8Array((stride + 1) * height);
  const candidates = Array.from({ length: 5 }, () => new Uint8Array(stride));
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const prev = row - stride;
    let best = 0;
    let bestScore = Infinity;
    for (let f = 0; f < 5; f++) {
      const line = candidates[f]!;
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const x = data[row + i]!;
        const a = i >= 4 ? data[row + i - 4]! : 0;
        const b = y > 0 ? data[prev + i]! : 0;
        const c = i >= 4 && y > 0 ? data[prev + i - 4]! : 0;
        const v =
          (x -
            (f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : paeth(a, b, c))) &
          0xff;
        line[i] = v;
        score += v < 128 ? v : 256 - v;
        if (score >= bestScore) break;
      }
      if (score < bestScore) {
        bestScore = score;
        best = f;
      }
    }
    // Only losing candidates stop early, so the winner's line is complete.
    const o = y * (stride + 1);
    out[o] = best;
    out.set(candidates[best]!, o + 1);
  }
  return out;
};

/**
 * Encode RGBA pixels as an 8-bit truecolor PNG with alpha.
 * @category encoding
 */
export const encode = Result.fn("Png.encode")(async function* (image: Image) {
  const { width, height, data } = image;
  yield* checkSize(this.name, width, height);
  if (data.length !== width * height * 4) {
    return yield* new InvalidImage({
      message: `${this.name}: data has ${data.length} bytes, expected ${width * height * 4}`,
    });
  }
  return yield* file(header(width, height, 8, 6), [], filterRows(data, width, height));
});

/**
 * Encode palette pixels as an indexed PNG at 1, 2, 4 or 8 bits per pixel, the smallest that
 * holds the palette. Colors with alpha below 255 are written to a `tRNS` chunk.
 * @category encoding
 */
export const encodeIndexed = Result.fn("Png.encodeIndexed")(async function* (image: IndexedImage) {
  const op = this.name;
  const { width, height, palette, pixels } = image;
  yield* checkSize(op, width, height);
  if (palette.length < 1 || palette.length > 256) {
    return yield* new InvalidImage({
      message: `${op}: palette must have 1 to 256 colors, got ${palette.length}`,
    });
  }
  if (
    palette.some(
      (color) => color.length !== 4 || color.some((v) => !Number.isInteger(v) || v < 0 || v > 255),
    )
  ) {
    return yield* new InvalidImage({
      message: `${op}: palette colors must be four integers from 0 to 255`,
    });
  }
  if (pixels.length !== width * height) {
    return yield* new InvalidImage({
      message: `${op}: pixels has ${pixels.length} entries, expected ${width * height}`,
    });
  }
  const depth = palette.length <= 2 ? 1 : palette.length <= 4 ? 2 : palette.length <= 16 ? 4 : 8;
  const perByte = 8 / depth;
  const stride = Math.ceil(width / perByte);
  // Palette images compress best unfiltered (filter type 0 on every row).
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1) + 1;
    for (let x = 0; x < width; x++) {
      const index = pixels[y * width + x]!;
      if (index >= palette.length) {
        return yield* new InvalidImage({
          message: `${op}: pixel (${x}, ${y}) indexes color ${index} of ${palette.length}`,
        });
      }
      const at = o + Math.floor(x / perByte);
      raw[at] = raw[at]! | (index << (8 - depth * (1 + (x % perByte))));
    }
  }
  const plte = chunk("PLTE", new Uint8Array(palette.flatMap(([r, g, b]) => [r, g, b])));
  let alphas = palette.map((color) => color[3]);
  while (alphas.length > 0 && alphas.at(-1) === 255) alphas = alphas.slice(0, -1);
  const extra = alphas.length > 0 ? [plte, chunk("tRNS", new Uint8Array(alphas))] : [plte];
  return yield* file(header(width, height, depth, 3), extra, raw);
});
