/*!
 * Copyright (c) 2023 Paul Miller (paulmillr.com)
 * SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * Ported from https://github.com/paulmillr/qr at 0ba1015452f42f9640c70c9fc171940b07902f6b
 * (MIT OR Apache-2.0; MIT chosen).
 */
/** GF(256) arithmetic and Reed-Solomon parity with QR's polynomial 0x11d. @module */

/**
 * GF(2^8) exp/log tables with the QR primitive polynomial 0x11d. EXP is
 * doubled so products of two logs index it without a mod. Shared with the
 * decoder (it corrects with the same field the encoder generates parity in);
 * the PURE-annotated initializer lets bundlers drop it for consumers that
 * only import the spec tables above.
 */
export const GF256: { exp: Uint8Array; log: Uint8Array } = /* @__PURE__ */ (() => {
  const exp = new Uint8Array(510);
  const log = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) {
    exp[i] = exp[i + 255] = x;
    log[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  return { exp, log };
})();

// Reed-Solomon generator polynomial (leading 1 dropped); one per symbol.
function rsGenerator(eccWords: number): Uint8Array {
  const { exp: EXP, log: LOG } = GF256;
  const gen = new Uint8Array(eccWords); // coefficients after the leading x^n
  gen[eccWords - 1] = 1;
  for (let i = 0, root = 1; i < eccWords; i++) {
    for (let j = 0; j < eccWords; j++) {
      const c = gen[j];
      gen[j] = (c ? EXP[LOG[c]! + LOG[root]!] : 0)! ^ (j + 1 < eccWords ? gen[j + 1] : 0)!;
    }
    root! = EXP[LOG[root]! + 1]!; // next power of alpha
  }
  return gen;
}

type RsCache = { gen: Uint8Array; mul32: Int32Array };
const RS_CACHE: (RsCache | undefined)[] = [];

// Generator and all coefficient*feedback products, shared by every symbol
// with the same parity length; entries are generated lazily. `mul32` holds
// products four to a word (coefficient j in byte j & 3 of word
// j >> 2) for the word-wise remainder loop.
export function rsCached(eccWords: number): RsCache {
  let cached = RS_CACHE[eccWords];
  if (cached !== undefined) return cached;
  const gen = rsGenerator(eccWords);
  const { exp: EXP, log: LOG } = GF256;
  const stride = (eccWords + 3) >>> 2;
  const mul32 = new Int32Array(256 * stride);
  for (let f = 1; f < 256; f++) {
    const lf = LOG[f]!;
    for (let j = 0; j < eccWords; j++) {
      const c = gen[j];
      if (c) mul32[f * stride + (j >>> 2)]! |= EXP[LOG[c]! + lf]! << (8 * (j & 3));
    }
  }
  return (RS_CACHE[eccWords] = { gen, mul32 });
}

const RS_TMP = /* @__PURE__ */ new Int32Array(8);
// Reed-Solomon parity via LFSR remainder, four coefficients a word: each
// data byte shifts the remainder down one byte across the words and XORs
// in the packed products row of the feedback byte.
export function rsEcc(data: Uint8Array, gen: Uint8Array, mul32: Int32Array): Uint8Array {
  const eccWords = gen.length;
  const stride = mul32.length >>> 8;
  const last = stride - 1;
  const w = RS_TMP.fill(0, 0, stride);
  for (let i = 0; i < data.length; i++) {
    let cur = w[0]!;
    const off = (data[i]! ^ (cur & 0xff)) * stride;
    for (let k = 0; k < last; k++) {
      const next = w[k + 1]!;
      w[k] = ((cur >>> 8) | (next << 24)) ^ mul32[off + k]!;
      cur = next;
    }
    w[last] = (cur >>> 8) ^ mul32[off + last]!;
  }
  const res = new Uint8Array(eccWords);
  for (let j = 0; j < eccWords; j++) res[j] = w[j >>> 2]! >>> (8 * (j & 3));
  return res;
}


export const { exp: EXP, log: LOG } = GF256;

/** Multiply two GF(256) elements. */
export const mul = (a: number, b: number) => (a && b ? EXP[LOG[a]! + LOG[b]!]! : 0);
/** Multiplicative inverse in GF(256); `a` must be nonzero. */
export const inv = (a: number) => EXP[255 - LOG[a]!]!;
