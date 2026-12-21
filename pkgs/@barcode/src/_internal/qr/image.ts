/*!
 * Copyright (c) 2023 Paul Miller (paulmillr.com)
 * SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * Ported from https://github.com/paulmillr/qr at 0ba1015452f42f9640c70c9fc171940b07902f6b
 * (MIT OR Apache-2.0; MIT chosen). Contains code derived from ZXing (Apache-2.0).
 */
/**
 * Input validation, pixel formats and luma conversion for the QR decoder.
 * @module
 */

export type Size = { height: number; width: number };

export type Image = Size & { data: Uint8Array | Uint8ClampedArray };

export type Point = { x: number; y: number };

export type Quad = [Point, Point, Point, Point];

export type DecodeOpts = {
  /** Retry-effort tier; one keeps only mandatory work, larger values admit more hypotheses. */
  effort?: number;
  /** Milliseconds available to optional retries; defaults to one 60-FPS frame budget. */
  timeLimit?: number;
};

export type QRScannerOpts = DecodeOpts & {
  maxSize: Size;
};

export type _QRLayer = {
  bitmap: Int32Array;
  blockHeight: number;
  blockWidth: number;
  blocks: Uint8Array;
  cuts: Int16Array;
  height: number;
  luma: Uint8Array;
  patternCount: number;
  patterns: Float64Array;
  used: boolean;
  width: number;
  words: number;
};

export const isLE: boolean = /* @__PURE__ */ (() =>
  new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44)();

export const cap = (value: number, min?: number, max?: number) => {
  let result = value;
  if (max !== undefined) result = Math.min(result, max);
  if (min !== undefined) result = Math.max(result, min);
  return result;
};

export type Luma = { width: number; height: number; data: Uint8Array };


export type InputFormat = { step: 3 | 4 };

// Decoder arenas are intended for camera-sized inputs. Keep every dimension and the caller-
// writable input arena bounded before constructing any typed arrays.
const MAX_IMAGE_SIDE = 4096;

// Validators report the first problem as a message; the caller turns it into `InvalidImage`.
const checkSize = (size: Size, name: '"img"'): string | number => {
  if (!Number.isSafeInteger(size.width) || !Number.isSafeInteger(size.height))
    return `${name} expected safe integer width and height`;
  if (size.width <= 0 || size.height <= 0) return `${name} expected positive width and height`;
  if (size.width > MAX_IMAGE_SIDE || size.height > MAX_IMAGE_SIDE)
    return `${name} expected width and height <= ${MAX_IMAGE_SIDE}, got ${size.width}x${size.height}`;
  return size.width * size.height;
};

const RGB: InputFormat = { step: 3 };

// Packed four-byte inputs intentionally ignore the fourth byte: the decoder consumes RGB
// channels and does not composite alpha.
const RGBA: InputFormat = { step: 4 };

export const checkOpts = (opts: DecodeOpts): string | undefined => {
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts))
    return `"opts" expected object, got type=${typeof opts}`;
  if (
    opts.effort !== undefined &&
    opts.effort !== Infinity &&
    (!Number.isSafeInteger(opts.effort) || opts.effort < 1)
  )
    return `invalid opts.effort=${opts.effort} (${typeof opts.effort})`;
  if (
    opts.timeLimit !== undefined &&
    opts.timeLimit !== Infinity &&
    (typeof opts.timeLimit !== 'number' || !Number.isFinite(opts.timeLimit) || opts.timeLimit < 0)
  )
    return `invalid opts.timeLimit=${opts.timeLimit} (${typeof opts.timeLimit})`;
  return undefined;
};
// The pixel layout of `img`, RGB or RGBA by data length.
export const checkImage = (img: Image): string | InputFormat => {
  const px = checkSize(img, '"img"');
  if (typeof px === 'string') return px;
  const data = img.data as unknown;
  if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray))
    return `"img.data" expected Uint8Array or Uint8ClampedArray, got ${typeof data}`;
  if (data.length === 3 * px) return RGB;
  if (data.length === 4 * px) return RGBA;
  return `"img.data" expected ${3 * px} or ${4 * px} bytes, got ${data.length}`;
};
// Luma of four-byte pixels straight from their words: (r + 2g + b) >> 2 with the fourth
// byte ignored. The view is signed because an opaque pixel sets the top bit, which an
// unsigned read would return as a double; every operation below is bitwise.
const copyWords = (
  out: Uint8Array,
  data: Image['data'],
  byteStart: number,
  n: number
) => {
  const words = new Int32Array(data.buffer, byteStart, n);
  let i = 0;
  for (; i + 3 < n; i += 4) {
    const p = words[i]!;
    const q = words[i + 1]!;
    const r = words[i + 2]!;
    const s = words[i + 3]!;
    out[i] = ((p & 255) + ((p >>> 7) & 510) + ((p >>> 16) & 255)) >> 2;
    out[i + 1] = ((q & 255) + ((q >>> 7) & 510) + ((q >>> 16) & 255)) >> 2;
    out[i + 2] = ((r & 255) + ((r >>> 7) & 510) + ((r >>> 16) & 255)) >> 2;
    out[i + 3] = ((s & 255) + ((s >>> 7) & 510) + ((s >>> 16) & 255)) >> 2;
  }
  for (; i < n; i++) {
    const p = words[i]!;
    out[i] = ((p & 255) + ((p >>> 7) & 510) + ((p >>> 16) & 255)) >> 2;
  }
};

// Luma of three-byte pixels from their words: three words carry four pixels, so a pixel's
// channels come from the word or word pair that holds them; the tail stays byte-wise.
const copyTriples = (
  out: Uint8Array,
  data: Image['data'],
  byteStart: number,
  n: number
) => {
  const words = new Int32Array(data.buffer, byteStart, (3 * n) >> 2);
  let i = 0;
  let w = 0;
  for (; i + 3 < n; i += 4, w += 3) {
    const a = words[w]!;
    const b = words[w + 1]!;
    const c = words[w + 2]!;
    out[i] = ((a & 255) + ((a >>> 7) & 510) + ((a >>> 16) & 255)) >> 2;
    out[i + 1] = ((a >>> 24) + ((b & 255) << 1) + ((b >>> 8) & 255)) >> 2;
    out[i + 2] = (((b >>> 16) & 255) + ((b >>> 23) & 510) + (c & 255)) >> 2;
    out[i + 3] = (((c >>> 8) & 255) + ((c >>> 15) & 510) + (c >>> 24)) >> 2;
  }
  for (let src = byteStart - data.byteOffset + i * 3; i < n; i++, src += 3)
    out[i] = (data[src]! + 2 * data[src + 1]! + data[src + 2]!) >> 2;
};

export const copyLuma = (out: Uint8Array, img: Image, { step }: InputFormat): void => {
  const { width, height, data } = img;
  if (step === 4 && isLE && (data.byteOffset & 3) === 0) {
    copyWords(out, data, data.byteOffset, width * height);
    return;
  }
  if (step === 3 && isLE && (data.byteOffset & 3) === 0) {
    copyTriples(out, data, data.byteOffset, width * height);
    return;
  }
  // Big-endian hosts and misaligned views.
  for (let i = 0, src = 0; i < width * height; i++, src += step)
    out[i] = (data[src]! + 2 * data[src + 1]! + data[src + 2]!) >> 2;
};
