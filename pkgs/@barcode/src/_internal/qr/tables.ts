/*!
 * Copyright (c) 2023 Paul Miller (paulmillr.com)
 * SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * Ported from https://github.com/paulmillr/qr at 0ba1015452f42f9640c70c9fc171940b07902f6b
 * (MIT OR Apache-2.0; MIT chosen).
 */
/**
 * QR spec tables and bit-level helpers shared by the encoder and the decoder.
 * @module
 */

/** Error correction level. */
export type ErrorCorrection = "low" | "medium" | "quartile" | "high";
/** Single-segment data mode. */
export type EncodingType = "numeric" | "alphanumeric" | "byte";

/**
 * ISO/IEC 18004:2024 Table 1: total codewords by version (shared with the
 * decoder). Computed as data modules / 8: symbol area minus function
 * patterns (finders+separators+format 191+timing, alignment grid overlaps
 * removed) minus version info for ver >= 7.
 */
export const BYTES: number[] = /* @__PURE__ */ (() => {
  const res: number[] = [];
  for (let ver = 1; ver <= 40; ver++) {
    let bits = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      const align = Math.floor(ver / 7) + 2;
      bits -= (25 * align - 10) * align - 55;
      if (ver >= 7) bits -= 36;
    }
    res.push(bits >>> 3);
  }
  return res;
})();
/** All error-correction levels, in spec table order (also the packed-table segment order). */
export const ECC_LEVELS: ErrorCorrection[] = ['low', 'medium', 'quartile', 'high'];
/** ISO/IEC 18004:2024 Table 9: ECC codewords per block, by level (shared with the decoder). */
// prettier-ignore
export const WORDS_PER_BLOCK: Record<ErrorCorrection, number[]> = {
  low: [
    7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28,
    28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
  ],
  medium: [
    10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26,
    26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
  ],
  quartile: [
    13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30,
    28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
  ],
  high: [
    17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28,
    30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
  ],
};
/** ISO/IEC 18004:2024 Table 9: error-correction block count by version and level. */
// prettier-ignore
export const ECC_BLOCKS: Record<ErrorCorrection, number[]> = {
  low:      [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  medium:   [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  quartile: [1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  high:     [1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
};

/** ISO/IEC 18004:2024 §7.9.1 Table 12: error-correction-level format indicators. */
export const EC_CODE: Record<ErrorCorrection, number> = { low: 1, medium: 0, quartile: 3, high: 2 };

/** ISO/IEC 18004:2024 Table 5: alphanumeric characters in value order. */
export const ALPHANUMERIC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

/**
 * Alignment pattern center coordinates for a version (ISO/IEC 18004:2024
 * Annex E). Exported for custom-design renderers (qrbtf-style module
 * classification): every alignment pattern is centered on (cx, cy) for each
 * pair from this list, except where it would overlap a finder pattern.
 * Coordinates are borderless-symbol module indices.
 */
export function alignmentPatterns(ver: number): number[] {
  if (ver === 1) return [];
  const last = 21 + 4 * (ver - 1) - 7;
  const count = Math.ceil((last - 6) / 28);
  let interval = Math.floor((last - 6) / count);
  if (interval % 2) interval += 1;
  else if (((last - 6) % count) * 2 >= count) interval += 2;
  const res = [6];
  for (let m = 1; m < count; m++) res.push(last - (count - m) * interval);
  res.push(last);
  return res;
}

/** BCH-protected masked format word from ISO/IEC 18004:2024 §7.9.1 and Annex C.2. */
export function formatBits(ecc: ErrorCorrection, mask: number): number {
  const data = (EC_CODE[ecc] << 3) | mask;
  let d = data;
  for (let i = 0; i < 10; i++) d = (d << 1) ^ ((d >> 9) * 0b10100110111);
  return ((data << 10) | d) ^ 0b101010000010010;
}
/** Golay-protected 18-bit version word (ISO/IEC 18004:2024 §7.10 / Annex D.2). */
export function versionBits(ver: number): number {
  let d = ver;
  for (let i = 0; i < 12; i++) d = (d << 1) ^ ((d >> 11) * 0b1111100100101);
  return (ver << 12) | d;
}

// Per-mode spec parameters: [lenBits v1-9, v10-26, v27-40, mode indicator, 1/6-bit char rate].
export const MODES: Record<EncodingType, number[]> = {
  numeric: [10, 12, 14, 1, 20],
  alphanumeric: [9, 11, 13, 2, 33],
  byte: [8, 16, 16, 4, 48],
};

export function capacity(ver: number, ecc: ErrorCorrection) {
  const bytes = BYTES[ver - 1]!;
  const words = WORDS_PER_BLOCK[ecc][ver - 1]!;
  const numBlocks = ECC_BLOCKS[ecc][ver - 1]!;
  const blockLen = Math.floor(bytes / numBlocks) - words;
  const shortBlocks = numBlocks - (bytes % numBlocks);
  return { words, numBlocks, shortBlocks, blockLen, capacity: (bytes - words * numBlocks) * 8 };
}
/**
 * ISO/IEC 18004:2024 Table 10 mask predicates, evaluated arithmetically as an
 * 8-bit vector (bit m set when mask predicate m fires at x,y). Shared with
 * the decoder, which tests a single mask's bit to unmask read modules.
 */
export function maskCalc(x: number, y: number): number {
  const x2 = x % 2;
  const y2 = y % 2;
  const x3 = x % 3;
  const xy3 = (x3 * (y % 3)) % 3;
  const xy2 = x2 & y2;
  let bits = 0;
  if (x2 === y2) bits |= 1;
  if (y2 === 0) bits |= 2;
  if (x3 === 0) bits |= 4;
  if ((x + y) % 3 === 0) bits |= 8;
  if ((Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0) bits |= 16;
  if (xy2 + xy3 === 0) bits |= 32;
  if ((xy2 + xy3) % 2 === 0) bits |= 64;
  if (((x2 ^ y2) + xy3) % 2 === 0) bits |= 128;
  return bits;
}
// Every predicate is periodic in 6 columns and 12 rows, so the vector is a
// 72-entry lookup filled once from the arithmetic.
const MASK_TABLE: Uint8Array = /* @__PURE__ */ (() => {
  const t = new Uint8Array(72);
  for (let y = 0; y < 12; y++) for (let x = 0; x < 6; x++) t[y * 6 + x] = maskCalc(x, y);
  return t;
})();
export function maskBits(x: number, y: number): number {
  return MASK_TABLE[(y % 12) * 6 + (x % 6)]!;
}

const POP16: Uint8Array = /* @__PURE__ */ (() => {
  const t = new Uint8Array(1 << 16);
  for (let i = 1; i < t.length; i++) t[i] = t[i >>> 1]! + (i & 1);
  return t;
})();
export const popcnt = (n: number): number => POP16[n & 0xffff]! + POP16[n >>> 16]!;

