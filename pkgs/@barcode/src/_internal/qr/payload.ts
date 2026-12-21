/*!
 * Copyright (c) 2023 Paul Miller (paulmillr.com)
 * SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * Ported from https://github.com/paulmillr/qr at 0ba1015452f42f9640c70c9fc171940b07902f6b
 * (MIT OR Apache-2.0; MIT chosen). Contains code derived from ZXing (Apache-2.0).
 */
/**
 * QR data segment parsing: numeric, alphanumeric, byte and ECI modes.
 * @module
 */
import { ALPHANUMERIC } from "./tables.ts";

export type DecodeResult = string | Error;

export type Attempt = DecodeResult;

export const FAIL = Object.freeze({
  data: Object.freeze(new Error('data')),
  dimension: Object.freeze(new Error('dimension')),
  finder: Object.freeze(new Error('finder')),
  format: Object.freeze(new Error('format')),
  alignment: Object.freeze(new Error('alignment')),
  rs: Object.freeze(new Error('rs')),
  timing: Object.freeze(new Error('timing')),
  version: Object.freeze(new Error('version')),
});

// ISO/IEC 18004:2024 §7.4.3.2 defines six-digit ECI assignment numbers, and
// §7.4.3.4 keeps an ECI active until another ECI changes it. Unsupported
// platform labels fail the decode.
const ECI_ENCODINGS: Record<number, string> = {
  1: 'iso-8859-1',
  2: 'ibm437',
  3: 'iso-8859-1',
  4: 'iso-8859-2',
  5: 'iso-8859-3',
  6: 'iso-8859-4',
  7: 'iso-8859-5',
  8: 'iso-8859-6',
  9: 'iso-8859-7',
  10: 'iso-8859-8',
  11: 'iso-8859-9',
  13: 'iso-8859-11',
  15: 'iso-8859-13',
  16: 'iso-8859-14',
  17: 'iso-8859-15',
  18: 'iso-8859-16',
  20: 'shift-jis',
  21: 'windows-1250',
  22: 'windows-1251',
  23: 'windows-1252',
  24: 'windows-1256',
  25: 'utf-16be',
  26: 'utf-8',
  28: 'big5',
  29: 'gbk',
  30: 'euc-kr',
};

// Native TextDecoder, not `Utf8` from `@d4ario0/stdx`: ECI selects among legacy encodings `@d4ario0/stdx` does not cover, and a
// scanned payload must decode leniently (U+FFFD) instead of failing on one bad byte.
const ECI_DECODERS: Record<number, TextDecoder | undefined> = {};

for (const [id, name] of Object.entries(ECI_ENCODINGS)) {
  try {
    ECI_DECODERS[+id] = new TextDecoder(name);
  } catch {
    ECI_DECODERS[+id] = undefined;
  }
}

const NUMERIC_LENGTH_BITS = Uint8Array.of(10, 12, 14);

const ALPHANUMERIC_LENGTH_BITS = Uint8Array.of(9, 11, 13);

const BYTE_LENGTH_BITS = Uint8Array.of(8, 16, 16);

type PayloadState = {
  position: number;
  data: Uint8Array;
  dataLen: number;
  bytes: Uint8Array;
  read(bits: number): number;
  views: Uint8Array[];
};

export const Payload = {
  create(): PayloadState {
    // Segment bytes sized by the first byte segment's symbol, and one prefix view per
    // length created on first use: a scanner that never decodes a byte segment of that
    // length never allocates it.
    const bytes = new Uint8Array(0);
    const views: Uint8Array[] = [];
    let state: PayloadState;
    const read = (bits: number) => {
      const start = state.position;
      if (start + bits > state.dataLen * 8) return -1;
      const data = state.data;
      const byte = start >> 3;
      // No field exceeds 16 bits, so three bytes cover it at any bit offset; bytes past the
      // end read as zero and are masked away with the rest of the window.
      const window = (data[byte]! << 16) | (data[byte + 1]! << 8) | data[byte + 2]!;
      state.position = start + bits;
      return (window >> (24 - (start & 7) - bits)) & ((1 << bits) - 1);
    };
    state = { position: 0, data: new Uint8Array(0), dataLen: 0, bytes, read, views };
    return state;
  },
  decode(
    state: PayloadState,
    data: Uint8Array,
    dataLen: number,
    version: number
  ): string | Error {
    state.position = 0;
    state.data = data;
    state.dataLen = dataLen;
    const read = state.read;
    const cls = version < 10 ? 0 : version < 27 ? 1 : 2;
    let eci = 26;
    let res = '';
    while (state.position + 4 <= dataLen * 8) {
      const mode = read(4);
      if (!mode) break;
      if (mode === 7) {
        const b0 = read(8);
        if (b0 < 0) return FAIL.data;
        if ((b0 & 0x80) === 0) eci = b0;
        else {
          const len = (b0 & 0xc0) === 0x80 ? 8 : 16;
          const value = read(len);
          if (value < 0) return FAIL.data;
          eci = (b0 & (len === 8 ? 0x3f : 0x1f)) << len;
          eci |= value;
        }
        continue;
      }
      if (mode === 1) {
        let length = read(NUMERIC_LENGTH_BITS[cls]!);
        if (length < 0) return FAIL.data;
        for (; length >= 3; length -= 3) {
          const value = read(10);
          if (value < 0 || value >= 1000) return FAIL.data;
          res += String(value).padStart(3, '0');
        }
        if (length) {
          const value = read(length === 2 ? 7 : 4);
          if (value < 0 || value >= 10 ** length) return FAIL.data;
          res += String(value).padStart(length, '0');
        }
      } else if (mode === 2) {
        let length = read(ALPHANUMERIC_LENGTH_BITS[cls]!);
        if (length < 0) return FAIL.data;
        for (; length >= 2; length -= 2) {
          const value = read(11);
          if (value < 0 || value >= 45 * 45) return FAIL.data;
          res += ALPHANUMERIC[(value / 45) | 0]! + ALPHANUMERIC[value % 45]!;
        }
        if (length) {
          const value = read(6);
          if (value < 0 || value >= 45) return FAIL.data;
          res += ALPHANUMERIC[value];
        }
      } else if (mode === 4) {
        const length = read(BYTE_LENGTH_BITS[cls]!);
        if (length < 0 || state.position + 8 * length > dataLen * 8) return FAIL.data;
        if (!ECI_ENCODINGS[eci]) return FAIL.data;
        if (state.bytes.length < dataLen) {
          state.bytes = new Uint8Array(dataLen);
          state.views.length = 0;
        }
        const view =
          state.views[length] ??
          (state.views[length] = new Uint8Array(state.bytes.buffer, 0, length));
        const decoder = ECI_DECODERS[eci];
        if (!decoder) return FAIL.data; // the runtime lacks this encoding
        for (let i = 0; i < length; i++) state.bytes[i] = read(8);
        res += decoder.decode(view);
      } else return FAIL.data;
    }
    return res;
  },
};
