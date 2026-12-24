/*!
 * Copyright (c) 2023 Paul Miller (paulmillr.com)
 * SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * Ported from https://github.com/paulmillr/qr at 0ba1015452f42f9640c70c9fc171940b07902f6b
 * (MIT OR Apache-2.0; MIT chosen).
 */
/**
 * Packed bit matrix, mask penalty scoring and symbol drawing for the encoder.
 * @module
 */
import { alignmentPatterns, formatBits, maskBits, popcnt, versionBits, type ErrorCorrection } from "./tables.ts";


const TRANSPOSE_TMP = /* @__PURE__ */ new Int32Array(32);
// 32x32 in-place bit-matrix transpose (butterfly network).
function transpose32(a: Int32Array): void {
  const masks = [0x55555555, 0x33333333, 0x0f0f0f0f, 0x00ff00ff, 0x0000ffff];
  for (let stage = 0; stage < 5; stage++) {
    const m = masks[stage]!;
    const s = 1 << stage;
    for (let i = 0; i < 32; i += s << 1) {
      for (let k = 0; k < s; k++) {
        const x = a[i + k]!;
        const y = a[i + k + s]!;
        const t = ((x >>> s) ^ y) & m;
        a[i + k] = x ^ (t << s);
        a[i + k + s] = y ^ t;
      }
    }
  }
}

// Packed square bit matrix: LSB-first bits, `words` i32 per row. Bits at
// x >= size are kept zero — the penalty scanners rely on that invariant.
// Signed words on purpose: every consumer is bitwise or popcount, and a
// v1 symbol never sets bit 31, so an engine that meets v1 first specializes
// on int32; the first full word from a Uint32Array then arrives as a double
// and the recompiled mixed-type code stays slower for the whole process.
export type Mat = { size: number; words: number; v: Int32Array };
export const mat = (size: number): Mat => {
  const words = (size + 31) >>> 5;
  return { size, words, v: new Int32Array(words * size) };
};
export const matGet = (m: Mat, x: number, y: number): number =>
  (m.v[y * m.words + (x >>> 5)]! >>> (x & 31)) & 1;
const matSet = (m: Mat, x: number, y: number, bit: number): void => {
  const i = y * m.words + (x >>> 5);
  const b = 1 << (x & 31);
  m.v[i] = bit ? m.v[i]! | b : m.v[i]! & ~b;
};

function transposeMat(src: Mat, dst: Mat): void {
  const { size, words, v } = src;
  const tmp = TRANSPOSE_TMP;
  for (let by = 0; by < size; by += 32) {
    for (let bx = 0; bx < words; bx++) {
      const rows = Math.min(32, size - by);
      for (let r = 0; r < rows; r++) tmp[r]! = v[(by + r) * words + bx]!;
      tmp.fill(0, rows);
      transpose32(tmp);
      for (let i = 0, dstY = bx * 32; i < 32 && dstY < size; i++, dstY++) {
        dst.v[dstY * dst.words + (by >>> 5)]! = tmp[i]!;
      }
    }
  }
}

// N1: runs >= 5 score 3 + (L-5), over all columns at once (32 per stripe).
// D_y = row^row+1 flags changes; a monochrome 5-window is 4 clear D bits, and
// each run contributes (L-4) windows plus one run-start window counted twice.
function runsPenaltyVertical(m: Mat): number {
  const { size, words, v } = m;
  const tail = size & 31 ? ~(-1 << (size & 31)) : -1;
  let score = 0;
  for (let wi = 0; wi < words; wi++) {
    const valid = wi === words - 1 ? tail : -1;
    let r3 = v[3 * words + wi]!;
    let dPrev = -1;
    let d0 = v[wi]! ^ v[words + wi]!;
    let d1 = v[words + wi]! ^ v[2 * words + wi]!;
    let d2 = v[2 * words + wi]! ^ r3;
    for (let y = 0, idx = 4 * words + wi; y <= size - 5; y++, idx += words) {
      const r4 = v[idx]!;
      const d3 = r3 ^ r4;
      const w = ~(d0 | d1 | d2 | d3) & valid;
      if (w) score += popcnt(w) + 2 * popcnt(w & dPrev);
      dPrev = d0;
      d0 = d1;
      d1 = d2;
      d2 = d3;
      r3 = r4;
    }
  }
  return score;
}

// N3: count 1011101 finder ratio with 4 light modules before/after, vertical,
// both patterns at once across a 32-column stripe.
function finderPenaltyVertical(m: Mat): number {
  const { size, words, v } = m;
  const tail = size & 31 ? ~(-1 << (size & 31)) : -1;
  let count = 0;
  for (let wi = 0; wi < words; wi++) {
    const valid = wi === words - 1 ? tail : -1;
    // The eleven-row window rolls down the stripe: ten words load once per
    // column, then each row step loads one new word and shifts the rest.
    let i = wi;
    let r0 = v[i]!;
    let r1 = v[(i += words)]!;
    let r2 = v[(i += words)]!;
    let r3 = v[(i += words)]!;
    let r4 = v[(i += words)]!;
    let r5 = v[(i += words)]!;
    let r6 = v[(i += words)]!;
    let r7 = v[(i += words)]!;
    let r8 = v[(i += words)]!;
    let r9 = v[(i += words)]!;
    for (let y = 0; y <= size - 11; y++) {
      const r10 = v[(i += words)]!;
      const m0 = valid & r0 & ~r1 & r2 & r3 & r4 & ~r5 & r6 & ~(r7 | r8 | r9 | r10);
      const m1 = valid & ~(r0 | r1 | r2 | r3) & r4 & ~r5 & r6 & r7 & r8 & ~r9 & r10;
      count += popcnt(m0) + popcnt(m1);
      r0 = r1;
      r1 = r2;
      r2 = r3;
      r3 = r4;
      r4 = r5;
      r5 = r6;
      r6 = r7;
      r7 = r8;
      r8 = r9;
      r9 = r10;
    }
  }
  return count;
}

// Score a symbol given both orientations. The 8-mask
// loop can supply a transposed candidate assembled by XOR (transposition is a
// bit permutation, so T(data^plane) = T(data)^T(plane)) instead of paying a
// butterfly transpose per mask. `limit` is the best score seen so far in that
// race: all terms are non-negative, so once a partial sum reaches it this
// mask can no longer win and the remaining scans — notably the expensive N3
// finder search — are skipped. The partial is only ever compared to `limit`.
function penaltyScore(m: Mat, t: Mat, limit: number = Infinity): number {
  const { size, words, v } = m;
  const adjacent = runsPenaltyVertical(m) + runsPenaltyVertical(t);
  if (adjacent >= limit) return adjacent;
  // N2: 3 points per 2x2 same-color box (overlapping). Valid left-edge
  // positions in the last word: one less than the bits it actually holds.
  const tail2 = ~(-1 << (size - 32 * (words - 1) - 1));
  let boxes = 0;
  let dark = 0;
  for (let y = 0; y < size; y++) {
    for (let wi = 0; wi < words; wi++) {
      const a0 = v[y * words + wi]!;
      dark += popcnt(a0!);
      if (y === size - 1) continue;
      const a1 = v[(y + 1) * words + wi]!;
      const n0 = wi + 1 < words ? v[y * words + wi + 1]! : 0;
      const n1 = wi + 1 < words ? v[(y + 1) * words + wi + 1]! : 0;
      const eqV = ~(a0 ^ a1);
      const eqH0 = ~(a0 ^ ((a0 >>> 1) | (n0 << 31)));
      const eqH1 = ~(a1 ^ ((a1 >>> 1) | (n1 << 31)));
      let w = eqV & eqH0 & eqH1;
      if (wi === words - 1) w &= tail2;
      boxes += popcnt(w);
    }
  }
  const total = size * size;
  const darkSteps = Math.ceil(
    Math.max(0, Math.abs(dark * 100 - total * 50) - total * 5) / (total * 5)
  );
  const partial = adjacent + 3 * boxes + 10 * darkSteps;
  if (partial >= limit) return partial;
  return partial + 40 * (finderPenaltyVertical(m) + finderPenaltyVertical(t));
}

function drawInfo(m: Mat, ver: number, ecc: ErrorCorrection, mask: number): void {
  const size = m.size;
  const bits = formatBits(ecc, mask);
  for (let i = 0; i < 15; i++) {
    const bit = (bits >> i) & 1;
    // Copy 1 around the top-left finder (skipping the timing row/column).
    if (i < 6) matSet(m, 8, i, bit);
    else if (i < 8) matSet(m, 8, i + 1, bit);
    else if (i === 8) matSet(m, 7, 8, bit);
    else matSet(m, 14 - i, 8, bit);
    // Copy 2 under the top-right / right of the bottom-left finder.
    if (i < 8) matSet(m, size - 1 - i, 8, bit);
    else matSet(m, 8, size - 15 + i, bit);
  }
  matSet(m, 8, size - 8, 1); // dark module
  if (ver >= 7) {
    const vbits = versionBits(ver);
    for (let i = 0; i < 18; i++) {
      const bit = (vbits >> i) & 1;
      const x = size - 11 + (i % 3);
      const y = (i / 3) | 0;
      matSet(m, x, y, bit);
      matSet(m, y, x, bit);
    }
  }
}

// Everything the symbol layout alone determines, built once per version and
// reused across encodes: the function-pattern template (data region zero),
// the zigzag placement order as packed (wordIndex << 5 | bitOffset) pixel
// positions, and the 8 mask XOR planes plus their transposes (for scoring
// both orientations without a per-mask transpose). Single slot — workloads
// overwhelmingly encode one version repeatedly; worst case (v40) ~190KB.
type SymCache = {
  ver: number;
  tpl: Int32Array;
  pos: Uint16Array;
  pair: Int32Array;
  planes: Int32Array[];
  planesT: Int32Array[];
  work: [Mat, Mat, Mat, Mat];
};
let symCache: SymCache | undefined;

function buildSymCache(ver: number): SymCache {
  const size = 21 + 4 * (ver - 1);
  const m = mat(size);
  const fun = new Uint8Array(size * size); // 1 = function or reserved cell
  const setF = (x: number, y: number, bit: number) => {
    matSet(m, x, y, bit);
    fun[y * size + x] = 1;
  };
  // Finder patterns + separators (clipped at the edges).
  for (const [fx, fy] of [
    [0, 0],
    [size - 7, 0],
    [0, size - 7],
  ]) {
    for (let dy = -1; dy < 8; dy++) {
      for (let dx = -1; dx < 8; dx++) {
        const x = fx! + dx;
        const y = fy! + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const on =
          dx >= 0 &&
          dx < 7 &&
          dy >= 0 &&
          dy < 7 &&
          (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx > 1 && dx < 5 && dy > 1 && dy < 5));
        setF(x, y, on ? 1 : 0);
      }
    }
  }
  // Alignment patterns (skip those overlapping finders).
  const align = alignmentPatterns(ver);
  for (const ay of align) {
    for (const ax of align) {
      if (fun[ay * size + ax]) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const on = Math.max(Math.abs(dx), Math.abs(dy)) !== 1;
          setF(ax + dx, ay + dy, on ? 1 : 0);
        }
      }
    }
  }
  // Timing patterns.
  for (let i = 0; i < size; i++) {
    if (!fun[6 * size + i]) setF(i, 6, i % 2 === 0 ? 1 : 0);
    if (!fun[i * size + 6]) setF(6, i, i % 2 === 0 ? 1 : 0);
  }
  // Reserve format / version / dark-module cells at zero (the "test form"
  // that mask penalties are scored on, python-qrcode compatible).
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      setF(8, i, 0); // column right of the top-left finder, skip timing
      setF(i, 8, 0); // row under the top-left finder
    }
    if (i < 8) {
      setF(size - 1 - i, 8, 0); // under the top-right finder
      setF(8, size - 1 - i, 0); // right of the bottom-left finder + dark module
    }
  }
  if (ver >= 7) {
    for (let i = 0; i < 18; i++) {
      const x = size - 11 + (i % 3);
      const y = (i / 3) | 0;
      setF(x, y, 0);
      setF(y, x, 0);
    }
  }
  // Zigzag placement order + per-mask XOR planes (data region only).
  const planes: Mat[] = [];
  for (let i = 0; i < 8; i++) planes.push(mat(size));
  const posBuf = new Uint16Array(size * size);
  let n = 0;
  for (let xOffset = size - 1, dir = -1, y = size - 1; xOffset > 0; xOffset -= 2, dir = -dir) {
    if (xOffset === 6) xOffset = 5; // skip the vertical timing column
    for (; ; y += dir) {
      for (let j = 0; j < 2; j++) {
        const x = xOffset - j;
        if (fun[y * size + x]) continue;
        const wi = y * m.words + (x >>> 5);
        posBuf[n++] = (wi << 5) | (x & 31);
        for (let p = 0, mb = maskBits(x, y); mb; p++, mb >>= 1) {
          if (mb & 1) planes[p]!.v[wi]! |= 1 << (x & 31);
        }
      }
      if (y + dir < 0 || y + dir >= size) break;
    }
  }
  // The zigzag fills a two-module column, so consecutive positions mostly
  // sit side by side in one word: such a pair is placed as one 2-bit OR.
  // Entries are (wordIndex << 6 | shift << 1 | 1), or 0 where the pair
  // straddles a word or a function pattern.
  const pair = new Int32Array(n >>> 1);
  for (let i = 0; i + 1 < n; i += 2) {
    const a = posBuf[i]!;
    const b = posBuf[i + 1]!;
    if (a >>> 5 === b >>> 5 && (a & 31) === (b & 31) + 1) {
      pair[i >>> 1] = ((a >>> 5) << 6) | ((b & 31) << 1) | 1;
    }
  }
  const planesT = planes.map((p) => {
    const t = mat(size);
    transposeMat(p, t);
    return t.v;
  });
  return {
    ver,
    tpl: m.v,
    pos: posBuf.slice(0, n),
    pair,
    planes: planes.map((p) => p.v),
    planesT,
    work: [mat(size), mat(size), mat(size), mat(size)],
  };
}

// Template copy + data-bit scatter along the cached zigzag order, then mask
// selection: XOR candidates wordwise (both orientations, from the cached
// transposed planes), score the test form, keep the first lowest
// (deterministic ties, python-qrcode compatible).
export function drawSymbol(
  ver: number,
  ecc: ErrorCorrection,
  data: Uint8Array,
  maskIdx?: number,
  test = false
): { symbol: Mat; mask: number } {
  if (symCache === undefined || symCache.ver !== ver) symCache = buildSymCache(ver);
  const { tpl, pos, pair, planes, planesT, work } = symCache;
  const [m, t, cand, candT] = work;
  m.v.set(tpl);
  const need = Math.min(8 * data.length, pos.length); // trailing remainder bits stay 0
  for (let i = 0; i < need; i += 2) {
    const two = (data[i >>> 3]! >>> (6 - (i & 7))) & 3;
    if (two === 0) continue;
    const pr = pair[i >>> 1]!;
    if (pr & 1) m.v[pr >>> 6]! |= two << ((pr >>> 1) & 31);
    else {
      if (two & 2) {
        const p = pos[i]!;
        m.v[p >>> 5]! |= 1 << (p & 31);
      }
      if (two & 1) {
        const p = pos[i + 1]!;
        m.v[p >>> 5]! |= 1 << (p & 31);
      }
    }
  }
  let mask = maskIdx;
  if (mask === undefined) {
    transposeMat(m, t); // the only transpose per encode; every mask reuses it
    let bestScore = Infinity;
    for (let p = 0; p < 8; p++) {
      const pv = planes[p]!;
      const ptv = planesT[p]!;
      for (let i = 0; i < cand.v.length; i++) {
        cand.v[i] = m.v[i]! ^ pv[i]!;
        candT.v[i] = t.v[i]! ^ ptv[i]!;
      }
      const score = penaltyScore(cand, candT, bestScore);
      if (score < bestScore) {
        bestScore = score;
        mask = p;
      }
    }
  }
  const pv = planes[mask!]!;
  for (let i = 0; i < m.v.length; i++) m.v[i]! ^= pv[i]!;
  if (!test) drawInfo(m, ver, ecc, mask!);
  return { symbol: m, mask: mask! };
}
