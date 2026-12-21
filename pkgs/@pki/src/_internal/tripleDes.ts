// FIPS 46-3. Table positions count from the most significant bit, starting at 1.
// Legacy compatibility only. S-box lookups are data dependent.
import type { Block64 } from "./cbc64.ts";

const ip = [
  58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4,
  62, 54, 46, 38, 30, 22, 14, 6, 64, 56, 48, 40, 32, 24, 16, 8,
  57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3,
  61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7,
];
const inverse = ip.map((_, i) => ip.indexOf(i + 1) + 1);
const pc1 = [
  57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18,
  10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36,
  63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22,
  14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
];
const pc2 = [
  14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10, 23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2,
  41, 52, 31, 37, 47, 55, 30, 40, 51, 45, 33, 48, 44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];
const rotations = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];
const p = [
  16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10,
  2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25,
];
const boxes = [
  [
    14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7,
    0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8,
    4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0,
    15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13,
  ],
  [
    15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10,
    3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5,
    0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15,
    13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9,
  ],
  [
    10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8,
    13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1,
    13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7,
    1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12,
  ],
  [
    7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15,
    13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9,
    10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4,
    3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14,
  ],
  [
    2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9,
    14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6,
    4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14,
    11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3,
  ],
  [
    12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11,
    10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8,
    9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6,
    4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13,
  ],
  [
    4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1,
    13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6,
    1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2,
    6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12,
  ],
  [
    13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7,
    1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2,
    7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8,
    2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11,
  ],
];

// Fuse substitution and permutation P. Each box contributes four disjoint bits.
const sp = boxes.map((box, i) => Uint32Array.from({ length: 64 }, (_, x) => {
  const row = ((x & 32) >> 4) | (x & 1);
  const nibble = box[row * 16 + ((x >> 1) & 15)] << (28 - 4 * i);
  return p.reduce((out, bit) => (out << 1) | ((nibble >>> (32 - bit)) & 1), 0);
}));

function half(table: number[], offset: number, high: number, low: number) {
  let out = 0;
  for (let i = offset; i < offset + 32; i++) {
    const bit = table[i] - 1;
    out = (out << 1) | (((bit < 32 ? high : low) >>> (31 - (bit & 31))) & 1);
  }
  return out;
}

// Store each round key as eight six-bit groups in encryption order (EDE).
function schedule(key: Uint8Array) {
  const keys = new Uint8Array(3 * 16 * 8);
  for (let stage = 0; stage < 3; stage++) {
    const start = (stage * 8) % key.length;
    let rotation = 0;
    for (let round = 0; round < 16; round++) {
      rotation += rotations[round];
      const offset = stage * 128 + (stage === 1 ? 15 - round : round) * 8;
      for (let i = 0; i < 48; i++) {
        const position = pc2[i] - 1;
        const index = (position >= 28 ? 28 : 0) + (position + rotation) % 28;
        const bit = pc1[index] - 1;
        const value = (key[start + (bit >> 3)] >> (7 - (bit & 7))) & 1;
        const group = offset + Math.floor(i / 6);
        keys[group] = (keys[group] << 1) | value;
      }
    }
  }
  return keys;
}

export function tripleDes(key: Uint8Array): Block64 {
  const keys = schedule(key);
  return {
    destroy() { keys.fill(0); },
    transform(data, offset, decrypt) {
      const high = data.getUint32(offset), low = data.getUint32(offset + 4);
      let left = half(ip, 0, high, low), right = half(ip, 32, high, low);
      // Adjacent final and initial permutations cancel between the three stages.
      for (let round = 0; round < 48; round++) {
        const base = (decrypt ? 47 - round : round) * 8;
        let next = left;
        for (let i = 0; i < 8; i++) {
          // E expands each nibble with a neighbouring bit on both sides.
          const shift = (27 - 4 * i) & 31;
          const group = ((right >>> shift) | (right << (32 - shift))) & 63;
          next ^= sp[i][group ^ keys[base + i]];
        }
        left = right;
        right = next;
        if ((round & 15) === 15) [left, right] = [right, left];
      }
      data.setUint32(offset, half(inverse, 0, left, right));
      data.setUint32(offset + 4, half(inverse, 32, left, right));
    },
  };
}
