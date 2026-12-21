/*!
 * Copyright (c) 2023 Paul Miller (paulmillr.com)
 * SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * Ported from https://github.com/paulmillr/qr at 0ba1015452f42f9640c70c9fc171940b07902f6b
 * (MIT OR Apache-2.0; MIT chosen).
 */
/**
 * Text segmentation and data codeword assembly for the encoder.
 * @module
 */
import { Panic } from "@d4ario0/stdx/Data/TaggedErrors";
import * as Utf8 from "@d4ario0/stdx/Encoding/Utf8";
import { ALPHANUMERIC, MODES, capacity, type EncodingType, type ErrorCorrection } from "./tables.ts";
import { rsCached, rsEcc } from "./reed-solomon.ts";

export function detectType(str: string): EncodingType {
  let type: EncodingType = 'numeric';
  for (let i = 0; i < str.length; i++) {
    const v = ALNUM_VAL[str.charCodeAt(i)]!; // undefined past 127 -> byte
    if (!(v >= 0)) return 'byte';
    if (v > 9) type = 'alphanumeric';
  }
  return type;
}

// charCode -> alphanumeric value; -1 outside the Table 5 alphabet. Replaces
// a 45-char indexOf scan per character in the encode hot path.
export const ALNUM_VAL: Int8Array = /* @__PURE__ */ (() => {
  const t = new Int8Array(128).fill(-1);
  for (let i = 0; i < ALPHANUMERIC.length; i++) t[ALPHANUMERIC.charCodeAt(i)] = i;
  return t;
})();

// One run of the payload in a single mode.
export type Segment = { type: EncodingType; text: string };
// Persistent linked list of mode-switch boundaries for one active DP path.
type Switch = [pos: number, mode: number, prev: Switch | undefined];

// Fewest-bits split of text into numeric / alphanumeric / byte segments for
// one version class (header sizes differ per class). Shortest path over
// (character, mode) states as in Nayuki's "Optimal text segmentation for QR
// Codes": costs are in 1/6 bits so the 10/3 and 11/2 bit rates stay
// integral, and a segment is rounded up to whole bits where it ends.
export function segmentText(text: string, verClass: number): Segment[] {
  let end = text.length;
  const modes = Object.keys(MODES) as EncodingType[];
  const head = modes.map((t) => (4 + MODES[t][verClass]!) * 6);
  const cost = [...head];
  const prev: (Switch | undefined)[] = [];
  let mode = 0;
  for (let i = 0; i < end; i++) {
    const c = text.charCodeAt(i);
    const v = ALNUM_VAL[c]!; // undefined past 127
    // UTF-8 bytes per UTF-16 unit: a surrogate pair is 2 + 2. A lone
    // surrogate (3 bytes) is undercounted, which can only cost optimality:
    // capacity is checked against the encoded bytes.
    cost[0]! += v >= 0 && v < 10 ? 20 : Infinity;
    cost[1]! += v >= 0 ? 33 : Infinity;
    cost[2]! += c < 0x80 ? 48 : c < 0x800 || c >> 11 === 27 ? 96 : 144;
    // Best cost after closing a segment at char i (same predecessor for any mode switch).
    let bestCost = Infinity;
    for (let m = 0; m < 3; m++) {
      const w = Math.ceil(cost[m]! / 6) * 6;
      if (w < bestCost) {
        bestCost = w;
        mode = m;
      }
    }
    // Either keep mode m open, or close `mode` at i + 1 and open m.
    // For m === mode, bestCost + head[m] > cost[m], so prev[mode] is never overwritten.
    for (let m = 0; m < 3; m++) {
      const sw = bestCost + head[m]!;
      if (sw < cost[m]!) {
        cost[m] = sw;
        prev[m] = [i + 1, mode, prev[mode]];
      }
    }
  }
  const res: Segment[] = [];
  for (let p = prev[mode]; ; end = p![0], mode = p![1], p = p![2]) {
    res.unshift({ type: modes[mode]!, text: text.slice(p ? p[0] : 0, end) });
    if (!p) return res;
  }
}


export function encodeSegments(ver: number, ecc: ErrorCorrection, segments: Segment[]): Uint8Array {
  const cap = capacity(ver, ecc);
  const bytes = new Uint8Array(cap.capacity >>> 3);
  // MSB-first bit accumulator, flushed a byte at a time. Pushes are <= 16
  // bits and flushing keeps acc below 8 bits, so it never nears 32. Writes
  // past the end fall off the Uint8Array exactly like the old per-bit
  // writer's did; the overflow check below still sees the true bit count.
  let acc = 0;
  let accBits = 0;
  let bytePos = 0;
  const push = (value: number, len: number) => {
    acc = (acc << len) | value;
    for (accBits += len; accBits >= 8;) bytes[bytePos++] = (acc >>> (accBits -= 8)) & 0xff;
  };
  for (const { type, text } of segments) {
    const info = MODES[type];
    const lengthBits = info[((ver + 7) / 17) | 0]!;
    const src = type === 'byte' ? Utf8.encode(text) : text;
    const dataLen = src.length;
    if (dataLen >= 1 << lengthBits) throw new Panic(`${text.length} characters overflow the ${lengthBits}-bit length field`, undefined);
    push(info[3]!, 4);
    push(dataLen, lengthBits!);
    if (type === 'numeric') {
      for (let i = 0; i < dataLen; i += 3) {
        const n = Math.min(3, dataLen - i);
        push(Number(text.slice(i, i + n)), n * 3 + 1);
      }
    } else if (type === 'alphanumeric') {
      for (let i = 0; i + 1 < dataLen; i += 2)
        push(ALNUM_VAL[text.charCodeAt(i)]! * 45 + ALNUM_VAL[text.charCodeAt(i + 1)]!, 11);
      if (dataLen & 1) push(ALNUM_VAL[text.charCodeAt(dataLen - 1)]!, 6);
    } else {
      for (let i = 0; i < dataLen; i++) push((src as Uint8Array)[i]!, 8);
    }
  }
  let bitPos = bytePos * 8 + accBits;
  if (bitPos > cap.capacity) throw new Panic(`${bitPos} bits exceed version ${ver} capacity ${cap.capacity}`, undefined);
  if (accBits) bytes[bytePos] = (acc << (8 - accBits)) & 0xff;
  // Terminator/alignment zeros come from the flush; then pad codewords.
  bitPos += Math.min(4, cap.capacity - bitPos);
  if (bitPos & 7) bitPos += 8 - (bitPos & 7);
  for (let i = bitPos >>> 3, pad = 0; i < bytes.length; i++, pad ^= 1) bytes[i] = pad ? 0x11 : 0xec;
  // Split into RS blocks (short first), compute parity, interleave both.
  const { words, numBlocks, shortBlocks, blockLen } = cap;
  const rs = rsCached(words!);
  const blocks: Uint8Array[] = [];
  const eccs: Uint8Array[] = [];
  for (let i = 0, pos = 0; i < numBlocks!; i++) {
    const len = blockLen + (i < shortBlocks ? 0 : 1);
    blocks.push(bytes.subarray(pos, pos + len));
    eccs.push(rsEcc(blocks[i]!, rs.gen, rs.mul32));
    pos += len;
  }
  const res = new Uint8Array(bytes.length + words! * numBlocks!);
  let p = 0;
  for (let i = 0; i <= blockLen; i++) {
    for (const b of blocks) if (i < b.length) res[p++]! = b[i]!;
  }
  for (let i = 0; i < words!; i++) for (const e of eccs) res[p++]! = e[i]!;
  return res;
}

// encoded buffer. Lone surrogates become the three-byte replacement character.
export function utf8Length(str: string): number {
  let len = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    len +=
      c < 0x80
        ? 1
        : c < 0x800
          ? 2
          : c >> 10 === 54 && str.charCodeAt(i + 1) >> 10 === 55
            ? (i++, 4)
            : 3;
  }
  return len;
}
