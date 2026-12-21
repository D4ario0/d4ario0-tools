/*!
 * Copyright (c) 2023 Paul Miller (paulmillr.com)
 * SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * Ported from https://github.com/paulmillr/qr at 0ba1015452f42f9640c70c9fc171940b07902f6b
 * (MIT OR Apache-2.0; MIT chosen). Contains code derived from ZXing (Apache-2.0).
 */
/**
 * Quads, homography helpers and size arithmetic for the QR decoder.
 * @module
 */
import { type Point } from "./image.ts";
import { popcnt, versionBits } from "./tables.ts";

// Squared center distance between two stride-4 pattern records (element offsets, not indices);
// the triple-geometry scans in makeTriple/prepareSets/pickPolarity share this shape.
export const dist2 = (pts: Float64Array, a: number, b: number) =>
  (pts[a]! - pts[b]!) ** 2 + (pts[a + 1]! - pts[b + 1]!) ** 2;

export const distance = (first: Point, second: Point) =>
  Math.hypot(second.x - first.x, second.y - first.y);

export const checkVersion = (m: Uint8Array, size: number) => {
  const ver = (size - 17) / 4;
  if (ver < 7) return true;
  let v1 = 0;
  let v2 = 0;
  for (let i = 0; i < 18; i++) {
    const x = size - 11 + (i % 3);
    const y = (i / 3) | 0;
    v1 |= m[y * size + x]! << i;
    v2 |= m[x * size + y]! << i;
  }
  const expected = versionBits(ver);
  const d1 = popcnt(expected ^ v1);
  const d2 = popcnt(expected ^ v2);
  // Version 7+ carries two redundant BCH words; at least one must identify
  // the version implied by the sampled dimension within its radius-3 budget.
  return d1 <= 3 || d2 <= 3;
};

// 3x3 projective transform in row-major layout,
// row-major in a Float64Array: [a11 a12 a13 a21 a22 a23 a31 a32 a33],
// applied to column vectors [u, v, 1] with a perspective divide.
export function squareToQuad(out: Float64Array, points: Float64Array): void {
  const x1 = points[0]!;
  const y1 = points[1]!;
  const x2 = points[2]!;
  const y2 = points[3]!;
  const x3 = points[4]!;
  const y3 = points[5]!;
  const x4 = points[6]!;
  const y4 = points[7]!;
  const dx3 = x1 - x2 + x3 - x4;
  const dy3 = y1 - y2 + y3 - y4;
  if (dx3 === 0 && dy3 === 0) {
    out[0] = x2 - x1;
    out[1] = x3 - x2;
    out[2] = x1!;
    out[3] = y2 - y1;
    out[4] = y3 - y2;
    out[5] = y1!;
    out[6] = 0;
    out[7] = 0;
    out[8] = 1;
    return;
  }
  const dx1 = x2 - x3;
  const dx2 = x4 - x3;
  const dy1 = y2 - y3;
  const dy2 = y4 - y3;
  const den = dx1 * dy2 - dx2 * dy1;
  const a31 = (dx3 * dy2 - dx2 * dy3) / den;
  const a32 = (dx1 * dy3 - dx3 * dy1) / den;
  out[0] = x2 - x1 + a31 * x2;
  out[1] = x4 - x1 + a32 * x4;
  out[2] = x1!;
  out[3] = y2 - y1 + a31 * y2;
  out[4] = y4 - y1 + a32 * y4;
  out[5] = y1!;
  out[6] = a31;
  out[7] = a32;
  out[8] = 1;
}

// adj[r][c] is the (c, r) cofactor: products commute exactly in IEEE 754, so
// the loop matches a hand-unrolled adjugate bit for bit.
export const adjugate = (o: Float64Array, m: Float64Array): void => {
  for (let i = 0; i < 9; i++) {
    const r = (i / 3) | 0;
    const c = i % 3;
    const r1 = ((c + 1) % 3) * 3;
    const r2 = ((c + 2) % 3) * 3;
    const c1 = (r + 1) % 3;
    const c2 = (r + 2) % 3;
    o[i] = m[r1 + c1]! * m[r2 + c2]! - m[r1 + c2]! * m[r2 + c1]!;
  }
};

export const ptMul = (o: Float64Array, a: Float64Array, b: Float64Array): void => {
  // Cache one input row so the product may replace its left operand.
  for (let r = 0; r < 9; r += 3) {
    const a0 = a[r]!;
    const a1 = a[r + 1]!;
    const a2 = a[r + 2]!;
    for (let c = 0; c < 3; c++) o[r + c] = a0 * b[c]! + a1 * b[c + 3]! + a2 * b[c + 6]!;
  }
};

// Store a clockwise quadrilateral as interleaved x/y coordinates without allocating points.
export const packQuad = (
  quad: Float64Array,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number
): void => {
  quad[0] = x0;
  quad[1] = y0;
  quad[2] = x1;
  quad[3] = y1;
  quad[4] = x2;
  quad[5] = y2;
  quad[6] = x3;
  quad[7] = y3;
};

// Legal QR sides are 17 + 4 * version. Non-finite estimates coerce to zero and fail the
// caller's dimension bounds rather than reaching projection.
export const snapSize = (estimate: number) => (Math.round((estimate - 17) / 4) * 4 + 17) | 0;
