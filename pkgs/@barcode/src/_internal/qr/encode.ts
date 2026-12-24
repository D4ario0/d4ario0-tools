/*!
 * Copyright (c) 2023 Paul Miller (paulmillr.com)
 * SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * Ported from https://github.com/paulmillr/qr at 0ba1015452f42f9640c70c9fc171940b07902f6b
 * (MIT OR Apache-2.0; MIT chosen).
 */
/**
 * QR encoder: validates options, picks the smallest version, assembles codewords and draws the
 * symbol. Returns the borderless module matrix with its version and mask.
 * @module
 */
import { Result } from "@d4ario0/stdx/result";
import { ALPHANUMERIC, ECC_LEVELS, MODES, capacity, type EncodingType, type ErrorCorrection } from "./tables.ts";
import { ALNUM_VAL, detectType, encodeSegments, segmentText, utf8Length, type Segment } from "./segments.ts";
import { drawSymbol } from "./bitmap.ts";
import { DataTooLong, InvalidInput } from "./errors.ts";
import type { Matrix } from "../drawing.ts";

/** Encoder options; see `Options` in `Qr.ts`. */
export interface EncodeOptions {
  readonly ecc?: ErrorCorrection | undefined;
  readonly encoding?: EncodingType | "mixed" | undefined;
  readonly version?: number | undefined;
  readonly mask?: number | undefined;
}

/** The borderless module matrix, with the version and mask that were chosen. */
export interface Encoded {
  readonly modules: Matrix;
  readonly version: number;
  readonly mask: number;
}

const invalid = (message: string) => new InvalidInput({ message, cause: undefined });

/** Encode `text` as a square symbol without quiet zone. */
export const encodeMatrix = /* @__PURE__ */ (/* @__PURE__ */ Result.fn("Qr.make"))(function* (text: string, options: EncodeOptions = {}) {
  const op = this.name;
  const { version, mask } = options;
  const ecc = options.ecc ?? "medium";
  if (version !== undefined && !(Number.isSafeInteger(version) && version >= 1 && version <= 40))
    return yield* invalid(`${op}: invalid version=${version}. Expected integer [1..40]`);
  if (!ECC_LEVELS.includes(ecc)) return yield* invalid(`${op}: invalid ecc=${ecc}`);
  // 'mixed' opts into multiple segments; the default stays one segment in the smallest single mode.
  const mixed = options.encoding === "mixed";
  const encoding = options.encoding === undefined || mixed ? detectType(text) : options.encoding;
  if (!MODES[encoding]) return yield* invalid(`${op}: invalid encoding=${encoding}`);
  if (encoding !== "byte") {
    const limit = encoding === "numeric" ? 10 : ALPHANUMERIC.length;
    for (let i = 0; i < text.length; i++) {
      const v = ALNUM_VAL[text.charCodeAt(i)]; // undefined past 127
      if (!(v !== undefined && v >= 0 && v < limit)) {
        const ch = String.fromCodePoint(text.codePointAt(i)!);
        return yield* invalid(`${op}: Unknown letter: "${ch}". Allowed: ${ALPHANUMERIC.slice(0, limit)}`);
      }
    }
  }
  if (mask !== undefined && !(Number.isSafeInteger(mask) && mask >= 0 && mask <= 7))
    return yield* invalid(`${op}: invalid mask=${mask}`);
  const end = version ?? 40;
  // Every character costs at least 10/3 bits (numeric): reject impossible payloads before segmenting.
  if (text.length * 10 > capacity(end, ecc).capacity * 3) return yield* new DataTooLong({ message: `${op}: Capacity overflow` });
  let curCls = -1;
  let segs: Segment[] = [];
  let bits = 0;
  let ver = version ?? 1;
  for (; ver <= end; ver++) {
    const cls = ((ver + 7) / 17) | 0;
    if (cls !== curCls) {
      curCls = cls;
      segs = mixed ? segmentText(text, cls) : [{ type: encoding, text }];
      bits = 0;
      for (const { type, text: part } of segs) {
        const info = MODES[type]!;
        const len = type === "byte" ? utf8Length(part) : part.length;
        bits += 4 + info[cls]! + Math.ceil((len * info[4]!) / 6);
      }
    }
    if (bits <= capacity(ver, ecc).capacity) break;
  }
  if (ver > end) return yield* new DataTooLong({ message: `${op}: Capacity overflow` });
  const drawn = drawSymbol(ver, ecc, encodeSegments(ver, ecc, segs), mask);
  const { size, words, v } = drawn.symbol;
  const res: boolean[][] = new Array(size);
  for (let y = 0; y < size; y++) {
    const row: boolean[] = new Array(size);
    const base = y * words;
    for (let x = 0; x < size; x++) row[x] = ((v[base + (x >>> 5)]! >>> (x & 31)) & 1) === 1;
    res[y] = row;
  }
  const encoded: Encoded = { modules: res, version: ver, mask: drawn.mask };
  return encoded;
});
