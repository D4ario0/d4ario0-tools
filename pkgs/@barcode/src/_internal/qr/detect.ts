/*!
 * Copyright (c) 2023 Paul Miller (paulmillr.com)
 * SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * Ported from https://github.com/paulmillr/qr at 0ba1015452f42f9640c70c9fc171940b07902f6b
 * (MIT OR Apache-2.0; MIT chosen). Contains code derived from ZXing (Apache-2.0).
 */
/**
 * Binarization and finder pattern detection over the grayscale pyramid.
 * @module
 */
import { type DecodeOpts, type Luma, type Point, type _QRLayer, cap, isLE } from "./image.ts";
import { distance } from "./geometry.ts";
import { mul } from "./reed-solomon.ts";

// Projection reads luma through the threshold grid computed during binarization.
// `sh` is 3 for the layer that owns the grid and grows when native luma reuses
// a lower-resolution layer's thresholds.
export type Plane = {
  d: Uint8Array;
  cut: Int16Array;
  W: number;
  H: number;
  bw: number;
  sh: number;
};

// --- finder patterns ---
type Pattern = { x: number; y: number; ms: number };

export type Triple = { tl: Pattern; tr: Pattern; bl: Pattern };

export type LocatedAligner = { point: Point; x: number; y: number };

// Threaded through projection so callbacks can be mapped back into the
// caller's original-image coordinates.
export type Ctx = {
  opts: DecodeOpts;
  scale: number;
  ox: number;
  oy: number;
  // Finest luma plane offered to downscaled sampling; `r` = layer index (scale factor 2^r).
  fine?: { luma: Luma; r: number };
};

export type ScannerTriple = Triple & {
  inverted: boolean;
  tlIndex: number;
  trIndex: number;
  blIndex: number;
};

// A fractional initial value establishes unboxed-double fields before per-frame writes.
export const makePattern = (): Pattern => ({ x: 0.1, y: 0.1, ms: 0.1 });

export type ScannerLayer = _QRLayer & {
  // Four luma pixels per word for the binarizer; undefined on big-endian hosts.
  readonly lumaWords: Int32Array | undefined;
  readonly plane: Plane;
  readonly context: Ctx;
  // Finder search runs on this layer; false on a native layer past nativeLimit.
  search: boolean;
  found: boolean;
  inverted: Uint8Array;
  readonly sets: Float64Array;
  setCount: number;
  setCursor: number;
  setsReady: boolean;
  // Round-0 pick as an id bag (sum/min/max identify the unordered id multiset); retry pops
  // skip a matching set instead of re-attempting the mandatory triple.
  pickSum: number;
  pickLo: number;
  pickHi: number;
};

// Read one packed bitmap bit; -1 is an out-of-bounds sentinel distinct from either polarity.
export const bit = (layer: ScannerLayer, x: number, y: number) => {
  if (x < 0 || y < 0 || x >= layer.width || y >= layer.height) return -1;
  return (layer.bitmap[y * layer.words + (x >>> 5)]! >>> (x & 31)) & 1;
};

// Return the module pitch of a tolerant 1:1:3:1:1 finder run, or zero when it does not fit.
export const ratio = (a: number, b: number, c: number, d: number, e: number) => {
  const total = a + b + c + d + e;
  if (total < 7) return 0;
  // Half-module tolerance accommodates sampling noise around the three-module center:
  // each side run within (0.5, 1.5) modules and the center within (1.5, 4.5), tested on
  // integer runs as 14 * run against multiples of the seven-module total.
  const lo = total;
  const hi = 3 * total;
  return lo < 14 * a &&
    14 * a < hi &&
    lo < 14 * b &&
    14 * b < hi &&
    hi < 14 * c &&
    14 * c < 9 * total &&
    lo < 14 * d &&
    14 * d < hi &&
    lo < 14 * e &&
    14 * e < hi
    ? total / 7
    : 0;
};

// Consecutive `color` bits from (x,y) inclusive stepping (dx,dy); stops on mismatch, border,
// or once the count passes `cap` (bit-walk semantics: at most floor(cap)+1 bits count).
// Horizontal runs consume whole bitmap words through clz32; vertical runs must step per bit.
export const run = (
  layer: ScannerLayer,
  x: number,
  y: number,
  dx: number,
  dy: number,
  color: number,
  cap: number
): number => {
  let n = 0;
  if (dy) {
    if (x < 0 || x >= layer.width) return 0;
    // The column's word offset and mask are fixed; only the row bound moves per step.
    const bitmap = layer.bitmap;
    const words = layer.words;
    const height = layer.height;
    const mask = 1 << (x & 31);
    const want = color ? mask : 0;
    let pos = y * words + (x >>> 5);
    while (y >= 0 && y < height && (bitmap[pos]! & mask) === want && n <= cap) {
      n++;
      y += dy;
      pos += dy * words;
    }
    return n;
  }
  if (y < 0 || y >= layer.height) return 0;
  const row = y * layer.words;
  while (x >= 0 && x < layer.width && n <= cap) {
    const shift = x & 31;
    // 1-bits of `stops` mark where the run ends; windowed toward the walk direction so
    // clz32 (left) or the isolated lowest bit (right) yields the matching-bit count.
    const stops = color ? ~layer.bitmap[row + (x >>> 5)]! : layer.bitmap[row + (x >>> 5)]!;
    const w = dx > 0 ? stops >> shift : stops << (31 - shift);
    const span = dx > 0 ? Math.min(32 - shift, layer.width - x) : shift + 1;
    const first = !w ? 32 : dx > 0 ? 31 - Math.clz32(w & -w) : Math.clz32(w);
    const len = Math.min(first, span);
    n += len;
    x += dx * len;
    if (first < span) break;
  }
  return Math.min(n, Math.floor(cap) + 1);
};

// 1:1:3:1:1 cross-check from (cx,cy) along (dx,dy). Returns the refined center coordinate,
// or the measured pitch when requested, and -1 on ratio failure.
export const cross = (
  layer: ScannerLayer,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  maxMs: number,
  inverted: boolean,
  measure = false
): number => {
  const center = +!inverted;
  const side = +inverted;
  let back = run(layer, cx, cy, -dx, -dy, center, Infinity);
  const forward = run(layer, cx + dx, cy + dy, dx, dy, center, Infinity);
  const r2 = back + forward;
  // ratio() needs a center run over 1.5 modules and every other run under that, so a center
  // shorter than two bits or no longer than a neighbor fails before the remaining runs.
  if (r2 < 2) return -1;
  const r1 = run(layer, cx - dx * back, cy - dy * back, -dx, -dy, side, maxMs);
  if (r1 >= r2) return -1;
  back += r1;
  const r0 = run(layer, cx - dx * back, cy - dy * back, -dx, -dy, center, maxMs);
  if (r0 >= r2) return -1;
  back += r0;
  const start = (dx ? cx : cy) - back;
  let ahead = 1 + forward;
  const r3 = run(layer, cx + dx * ahead, cy + dy * ahead, dx, dy, side, maxMs);
  if (r3 >= r2) return -1;
  ahead += r3;
  const r4 = run(layer, cx + dx * ahead, cy + dy * ahead, dx, dy, center, maxMs);
  if (!ratio(r0, r1, r2, r3, r4)) return -1;
  return measure ? (r0 + r1 + r2 + r3 + r4) / 7 : start + 1 + r0 + r1 + r2 / 2;
};

// Vertical 1:1:3:1:1 cross at a pattern center, capped by its module size — the shared
// entry for center refinement and pitch measurement.
export const vertical = (layer: ScannerLayer, pattern: Pattern, inverted: boolean, measure = false) => {
  const limit = 3 * pattern.ms;
  return cross(layer, Math.round(pattern.x), Math.round(pattern.y), 0, 1, limit, inverted, measure);
};

// Recenter a finder vertically then horizontally; return total movement or -1 on cross failure.
const refinePattern = (layer: ScannerLayer, pattern: Pattern, inverted: boolean) => {
  const y = vertical(layer, pattern, inverted);
  if (y < 0) return -1;
  const limit = 3 * pattern.ms;
  const x = cross(layer, Math.round(pattern.x), Math.round(y), 1, 0, limit, inverted);
  if (x < 0) return -1;
  const movement = Math.abs(x - pattern.x) + Math.abs(y - pattern.y);
  pattern.x = x;
  pattern.y = y;
  return movement;
};

// Refine all finder centers in place and require at least one to move.
export const refineTriple = (layer: ScannerLayer, triple: ScannerTriple) => {
  const tl = refinePattern(layer, triple.tl, triple.inverted);
  if (tl < 0) return false;
  const tr = refinePattern(layer, triple.tr, triple.inverted);
  if (tr < 0) return false;
  const bl = refinePattern(layer, triple.bl, triple.inverted);
  return bl >= 0 && tl + tr + bl > 0;
};

// Fit a grayscale finder template independently on each axis around a binary finder center.
export const fitPattern = (layer: ScannerLayer, pattern: Pattern, inverted: boolean) => {
  // Tenths of horizontal pitch; includes measured perspective squeeze.
  const luma = layer.luma;
  const fit = (axis: number) => {
    const center = axis ? pattern.y : pattern.x;
    const other = axis ? pattern.x : pattern.y;
    const radius = Math.ceil(pattern.ms);
    const lo = Math.round(center) - radius;
    const hi = Math.round(center) + radius;
    let best = center;
    let bestScore = -Infinity;
    for (let candidate = lo; candidate <= hi; candidate++)
      for (let scale = 5; scale <= 15; scale += 2) {
        const pitch = (pattern.ms * scale) / 10;
        const crossRadius = Math.round(pitch / 2);
        const side = Math.ceil(3.5 * pitch);
        let dark = 0;
        let darkCount = 0;
        let light = 0;
        let lightCount = 0;
        for (let along = -side; along <= side; along++) {
          const module = Math.abs(along / pitch);
          const expectedDark = module < 1.5 || module >= 2.5;
          for (let across = -crossRadius; across <= crossRadius; across++) {
            const x = Math.round(axis ? other + across : candidate + along);
            const y = Math.round(axis ? candidate + along : other + across);
            if (x < 0 || y < 0 || x >= layer.width || y >= layer.height) continue;
            const value = luma[y * layer.width + x]!;
            if (expectedDark) {
              dark += value;
              darkCount++;
            } else {
              light += value;
              lightCount++;
            }
          }
        }
        let score = light / lightCount - dark / darkCount;
        if (inverted) score = -score;
        if (score > bestScore) {
          best = candidate;
          bestScore = score;
        }
      }
    return best;
  };
  pattern.x = fit(0);
  pattern.y = fit(1);
};

// Apply the projective map at (x,y). The returned pair is scalar-replaced at inlined call
// sites (verified via --trace-gc + TFEscapeAnalysis), so hot callers stay allocation-free.
export const mapPoint = (map: Float64Array, x: number, y: number): Point => {
  const den = map[6]! * x + map[7]! * y + map[8]!;
  return {
    x: (map[0]! * x + map[1]! * y + map[2]!) / den,
    y: (map[3]! * x + map[4]! * y + map[5]!) / den,
  };
};

// Vertical run pitch at a finder center: mean 1:1:3:1:1 run height, or 0 on ratio failure.
const crossPitch = (layer: ScannerLayer, pattern: Pattern, inverted: boolean) => {
  const pitch = vertical(layer, pattern, inverted, true);
  return pitch < 0 ? 0 : pitch;
};

// Combine horizontal and vertical finder runs into one perspective-tolerant pitch.
export const finderPitch = (layer: ScannerLayer, pattern: Pattern) => {
  const vertical = crossPitch(layer, pattern, false);
  return vertical ? Math.sqrt(pattern.ms * vertical) : 0;
};

// Average the endpoint pitches after projecting horizontal/vertical runs onto their shared edge.
export const edgePitch = (layer: ScannerLayer, first: Pattern, second: Pattern, inverted: boolean) => {
  const dx = second.x - first.x;
  const dy = second.y - first.y;
  const length = distance(first, second);
  if (!length) return 0;
  const pitch = (pattern: Pattern) => {
    const vertical = crossPitch(layer, pattern, inverted);
    if (!vertical) return 0;
    return Math.sqrt(((dx / length) * pattern.ms) ** 2 + ((dy / length) * vertical) ** 2);
  };
  const firstPitch = pitch(first);
  const secondPitch = pitch(second);
  return firstPitch && secondPitch ? (firstPitch + secondPitch) / 2 : 0;
};

/** Thrown when a layer holds more finder candidates than 7x7 cells; `decodeQR` reports a miss. */
export class FinderOverflow extends Error {}

// Double a layer's finder records, up to one per 7x7 cell of the staged frame.
const growFinders = (layer: ScannerLayer): Float64Array => {
  const centers = Math.ceil(layer.width / 7) * Math.ceil(layer.height / 7);
  const count = layer.inverted.length;
  if (count >= centers)
    throw new FinderOverflow(`finder storage exhausted at ${layer.width}x${layer.height}`);
  const records = Math.min(centers, count * 2);
  const patterns = new Float64Array(records * 4);
  patterns.set(layer.patterns);
  const inverted = new Uint8Array(records);
  inverted.set(layer.inverted);
  layer.patterns = patterns;
  layer.inverted = inverted;
  return patterns;
};

// Confidence (slot 3) stays behind: every consumer reads it straight from the record.
export const copyPattern = (layer: ScannerLayer, index: number, out: Pattern) => {
  const pos = index * 4;
  out.x = layer.patterns[pos]!;
  out.y = layer.patterns[pos + 1]!;
  out.ms = layer.patterns[pos + 2]!;
};

// Swap two stride-5 retry records: [rank, inverted, finder0, finder1, finder2].
export const swapSet = (layer: ScannerLayer, a: number, b: number) => {
  const sets = layer.sets;
  const ap = a * 5;
  const bp = b * 5;
  for (let i = 0; i < 5; i++) {
    const value = sets[ap + i];
    sets[ap + i] = sets[bp + i]!;
    sets[bp + i] = value!;
  }
};

// Max-heap sift-down of the root over the first `end` set records.
export const siftDown = (layer: ScannerLayer, end: number) => {
  const sets = layer.sets;
  for (let index = 0; ;) {
    const left = index * 2 + 1;
    if (left >= end) return;
    const right = left + 1;
    const child = right < end && sets[right * 5]! > sets[left * 5]! ? right : left;
    if (sets[index * 5]! >= sets[child * 5]!) return;
    swapSet(layer, index, child);
    index = child;
  }
};

// Evaluate a low-degree-first GF(256) polynomial slice with Horner's method.
export const evalLow = (poly: Uint8Array, offset: number, length: number, x: number): number => {
  let value = 0;
  for (let i = length - 1; i >= 0; i--) value = mul(value, x) ^ poly[offset + i]!;
  return value;
};

// Row-ranged stages let the async scanner yield between bounded chunks without duplicating loops.
export const scanRows = {
  // Downsample two source rows into one pyramid row with a 2x2 box filter.
  resize(
    src: Uint8Array,
    dst: Uint8Array,
    width: number,
    dstWidth: number,
    from: number,
    to: number
  ) {
    // Whole words when rows keep word alignment: one word from each source row holds four
    // pixels, summed in two 16-bit lanes to produce two output pixels.
    if (isLE && (width & 3) === 0 && (dstWidth & 1) === 0 && (src.byteOffset & 3) === 0) {
      const words = new Int32Array(src.buffer, src.byteOffset, (width * (to << 1)) >> 2);
      const wordsPerRow = width >> 2;
      const pairs = dstWidth >> 1;
      for (let y = from; y < to; y++) {
        const w0 = (y << 1) * wordsPerRow;
        const w1 = w0 + wordsPerRow;
        let dstPos = y * dstWidth;
        for (let k = 0; k < pairs; k++) {
          const a = words[w0 + k]!;
          const b = words[w1 + k]!;
          const sum =
            (a & 0x00ff00ff) +
            (b & 0x00ff00ff) +
            ((a >>> 8) & 0x00ff00ff) +
            ((b >>> 8) & 0x00ff00ff);
          dst[dstPos] = ((sum & 0xffff) + 2) >> 2;
          dst[dstPos + 1] = ((sum >>> 16) + 2) >> 2;
          dstPos += 2;
        }
      }
      return;
    }
    for (let y = from; y < to; y++) {
      let srcPos = (y << 1) * width;
      let dstPos = y * dstWidth;
      for (let x = 0; x < dstWidth; x++) {
        dst[dstPos++] =
          (src[srcPos]! + src[srcPos + 1]! + src[srcPos + width]! + src[srcPos + width + 1]! + 2) >> 2;
        srcPos += 2;
      }
    }
  },
  // Compute one local threshold per 8x8 block, including low-contrast predecessor propagation.
  blocks(layer: ScannerLayer, from: number, to: number) {
    const brightness = layer.luma;
    const block = 8;
    const bWidth = layer.blockWidth;
    const maxY = layer.height - block;
    const maxX = layer.width - block;
    const blocks = layer.blocks;
    for (let y = from; y < to; y++) {
      const yPos = cap(y * block, 0, maxY);
      for (let x = 0; x < bWidth; x++) {
        const xPos = cap(x * block, 0, maxX);
        let sum = 0;
        let min = 0xff;
        let max = 0;
        let pos = yPos * layer.width + xPos;
        // Eight pixels per block row, unrolled by hand; `block` is fixed at 8.
        for (let yy = 0; yy < block; yy++) {
          const p0 = brightness[pos]!;
          const p1 = brightness[pos + 1]!;
          const p2 = brightness[pos + 2]!;
          const p3 = brightness[pos + 3]!;
          const p4 = brightness[pos + 4]!;
          const p5 = brightness[pos + 5]!;
          const p6 = brightness[pos + 6]!;
          const p7 = brightness[pos + 7]!;
          sum += p0 + p1 + p2 + p3 + p4 + p5 + p6 + p7;
          if (p0 < min) min = p0!;
          if (p1 < min) min = p1!;
          if (p2 < min) min = p2!;
          if (p3 < min) min = p3!;
          if (p4 < min) min = p4!;
          if (p5 < min) min = p5!;
          if (p6 < min) min = p6!;
          if (p7 < min) min = p7!;
          if (p0 > max) max = p0!;
          if (p1 > max) max = p1!;
          if (p2 > max) max = p2!;
          if (p3 > max) max = p3!;
          if (p4 > max) max = p4!;
          if (p5 > max) max = p5!;
          if (p6 > max) max = p6!;
          if (p7 > max) max = p7!;
          pos += layer.width;
        }
        let average = Math.floor(sum / block ** 2);
        // Low-contrast blocks use the darkest sample to avoid erasing faint modules.
        if (max - min <= 24) {
          average = min / 2;
          if (y > 0 && x > 0) {
            const top = blocks[(y - 1) * bWidth + x]!;
            const left = blocks[y * bWidth + x - 1]!;
            const topLeft = blocks[(y - 1) * bWidth + x - 1]!;
            // The top weight is paired with the restored 5x5 smoother.
            const previous = (2 * top + left + topLeft) / 4;
            if (min < previous) average = previous;
          }
        }
        blocks[bWidth * y + x] = average >>> 0;
      }
    }
  },
  // Smooth block thresholds and write their 8x8 binary pixels into the packed bitmap.
  bitmap(layer: ScannerLayer, from: number, to: number) {
    const brightness = layer.luma;
    const block = 8;
    const bWidth = layer.blockWidth;
    const bHeight = layer.blockHeight;
    const maxY = layer.height - block;
    const maxX = layer.width - block;
    const blocks = layer.blocks;
    // Four pixels per word when rows keep word alignment.
    const lumaWords = (layer.width & 3) === 0 ? layer.lumaWords : undefined;
    for (let y = from; y < to; y++) {
      const yPos = cap(y * block, 0, maxY);
      // The historical 5x5 smoother improves perspective coverage. Its window is clamped
      // two blocks inside either edge, so it slides one column at a time between them:
      // each step drops the column sum leaving the window and adds the one entering it.
      const top = cap(y, 2, bHeight - 3);
      const row = bWidth * (top - 2);
      let c0 = blocks[row]! + blocks[row + bWidth]! + blocks[row + 2 * bWidth]!;
      c0 += blocks[row + 3 * bWidth]! + blocks[row + 4 * bWidth]!;
      let c1 = blocks[row + 1]! + blocks[row + 1 + bWidth]! + blocks[row + 1 + 2 * bWidth]!;
      c1 += blocks[row + 1 + 3 * bWidth]! + blocks[row + 1 + 4 * bWidth]!;
      let c2 = blocks[row + 2]! + blocks[row + 2 + bWidth]! + blocks[row + 2 + 2 * bWidth]!;
      c2 += blocks[row + 2 + 3 * bWidth]! + blocks[row + 2 + 4 * bWidth]!;
      let c3 = blocks[row + 3]! + blocks[row + 3 + bWidth]! + blocks[row + 3 + 2 * bWidth]!;
      c3 += blocks[row + 3 + 3 * bWidth]! + blocks[row + 3 + 4 * bWidth]!;
      let c4 = blocks[row + 4]! + blocks[row + 4 + bWidth]! + blocks[row + 4 + 2 * bWidth]!;
      c4 += blocks[row + 4 + 3 * bWidth]! + blocks[row + 4 + 4 * bWidth]!;
      let sum = c0 + c1 + c2 + c3 + c4;
      for (let x = 0; x < bWidth; x++) {
        const xPos = cap(x * block, 0, maxX);
        if (x > 2 && x <= bWidth - 3) {
          const col = row + x + 2;
          c0 = c1;
          c1 = c2;
          c2 = c3;
          c3 = c4;
          c4 = blocks[col]! + blocks[col + bWidth]! + blocks[col + 2 * bWidth]!;
          c4 += blocks[col + 3 * bWidth]! + blocks[col + 4 * bWidth]!;
          sum = c0 + c1 + c2 + c3 + c4;
        }
        const average = sum / 25;
        const cut = Math.floor(average);
        layer.cuts[y * bWidth + x] = cut;
        let pos = yPos * layer.width + xPos;
        const shift = xPos & 31;
        let word = yPos * layer.words + (xPos >>> 5);
        const lowMask = 0xff << shift;
        // A word-aligned row compares four pixels per word in two 16-bit lanes:
        // (cut + 256) - v sets lane bit 8 exactly when v <= cut, and no lane borrows
        // because every difference stays positive.
        const swar = lumaWords !== undefined && (pos & 3) === 0 && cut >= 0;
        const lanes = ((cut + 256) << 16) | (cut + 256);
        for (let yy = 0; yy < block; yy++) {
          let value = 0;
          if (swar) {
            const w0 = lumaWords[pos >> 2]!;
            const w1 = lumaWords[(pos >> 2) + 1]!;
            const a = lanes - (w0 & 0x00ff00ff);
            const b = lanes - ((w0 >>> 8) & 0x00ff00ff);
            const c = lanes - (w1 & 0x00ff00ff);
            const d = lanes - ((w1 >>> 8) & 0x00ff00ff);
            value =
              ((a >>> 8) & 1) |
              ((b >>> 7) & 2) |
              ((a >>> 22) & 4) |
              ((b >>> 21) & 8) |
              ((c >>> 4) & 16) |
              ((d >>> 3) & 32) |
              ((c >>> 18) & 64) |
              ((d >>> 17) & 128);
          } else {
            for (let xx = 0; xx < block; xx++) value |= +(brightness[pos + xx]! <= average) << xx;
          }
          layer.bitmap[word] = (layer.bitmap[word]! & ~lowMask) | (value << shift);
          if (shift > 24) {
            const highMask = (1 << (shift - 24)) - 1;
            layer.bitmap[word + 1] =
              (layer.bitmap[word + 1]! & ~highMask) | (value >>> (32 - shift));
          }
          pos += layer.width;
          word += layer.words;
        }
      }
    }
  },
  // Find and merge horizontally seeded finder crosses in every second row.
  find(layer: ScannerLayer, from: number, to: number) {
    // Rolling window over each row's run-length encoding (no per-row arrays):
    // check every 5-run window that starts, centers, and ends on a black run.
    // Each run is measured straight off the packed row: the word's opposite-color bits
    // are isolated with clz32 and whole words are consumed until a stop or the row's end.
    const width = layer.width;
    const words = layer.words;
    const bitmap = layer.bitmap;
    for (let y = from; y < to; y += 2) {
      let r0 = 0;
      let r1 = 0;
      let r2 = 0;
      let r3 = 0;
      let r4 = 0;
      let runs = 0;
      let at = y * words;
      let word = bitmap[at]!;
      let shift = 0;
      let previous = (word & 1) === 1;
      for (let x = 0; x < width;) {
        let length = 0;
        for (;;) {
          const stops = previous ? ~word : word!;
          const w = stops >> shift;
          const span = Math.min(32 - shift, width - x);
          const first = !w ? 32 : 31 - Math.clz32(w & -w);
          const len = Math.min(first, span);
          length += len;
          x += len;
          shift += len;
          if (first < span || x >= width) break;
          word = bitmap[++at]!;
          shift = 0;
        }
        r0 = r1;
        r1 = r2;
        r2 = r3;
        r3 = r4;
        r4 = length;
        runs++;
        const black = previous;
        previous = !previous;
        candidate: {
          // A center run exceeds 1.5 modules and its neighbors fall short of 1.5, so a
          // center no longer than a neighbor never passes ratio().
          if ((runs | 0) < 5 || r2 <= r1 || r2 <= r3) break candidate;
          const inverted = !black;
          const ms = ratio(r0, r1, r2, r3, r4);
          if (!ms) break candidate;
          const start = (x | 0) - r0 - r1 - r2 - r3 - r4;
          const cx = Math.round(start + r0 + r1 + r2 / 2);
          const limit = ms * 3;
          const cy = cross(layer, cx, y | 0, 0, 1, limit, inverted);
          if (cy < 0) break candidate;
          const refinedX = cross(layer, cx, Math.round(cy), 1, 0, limit, inverted);
          if (refinedX < 0) break candidate;
          let patterns = layer.patterns;
          const polarity = +inverted;
          for (let i = 0; i < layer.patternCount; i++) {
            const pos = i * 4;
            if (
              (layer.inverted[i]! & 1) !== polarity ||
              // Merge observations within two modules of the same finder center.
              Math.abs(patterns[pos]! - refinedX) >= 2 * ms ||
              Math.abs(patterns[pos + 1]! - cy) >= 2 * ms
            )
              continue;
            const count = patterns[pos + 3]! + 1;
            patterns[pos] = (patterns[pos]! * patterns[pos + 3]! + refinedX) / count;
            patterns[pos + 1] = (patterns[pos + 1]! * patterns[pos + 3]! + cy) / count;
            patterns[pos + 2] = (patterns[pos + 2]! * patterns[pos + 3]! + ms) / count;
            patterns[pos + 3] = count;
            break candidate;
          }
          const index = layer.patternCount++;
          const pos = index * 4;
          if (pos + 3 >= patterns.length) patterns = growFinders(layer);
          patterns[pos] = refinedX;
          patterns[pos + 1] = cy;
          patterns[pos + 2] = ms;
          patterns[pos + 3] = 1;
          layer.inverted[index] = polarity;
        }
      }
    }
  },
};
