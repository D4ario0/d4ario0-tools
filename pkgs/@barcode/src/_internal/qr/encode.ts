/*!
 * Copyright (c) 2023 Paul Miller (paulmillr.com)
 * SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * Ported from https://github.com/paulmillr/qr at 0ba1015452f42f9640c70c9fc171940b07902f6b
 * (MIT OR Apache-2.0; MIT chosen).
 */
/**
 * QR encoder: checks options, cuts text that does not fit, picks the smallest version, assembles codewords and draws the
 * symbol. Returns the borderless module matrix with its version and mask.
 * @module
 */
import { Panic } from "@d4ario0/stdx/tagged-errors";
import { ALPHANUMERIC, ECC_LEVELS, MODES, capacity, type EncodingType, type ErrorCorrection } from "./tables.ts";
import { ALNUM_VAL, detectType, encodeSegments, segmentText, utf8Length, type Segment } from "./segments.ts";
import { drawSymbol } from "./bitmap.ts";
import type { Matrix } from "../drawing.ts";

/** Encoder options; see `Options` in `Qr.ts`. */
export interface EncodeOptions {
  readonly ecc?: ErrorCorrection | undefined;
  readonly encoding?: EncodingType | "mixed" | undefined;
  readonly version?: number | undefined;
  readonly mask?: number | undefined;
}

/** The borderless module matrix, with the version and mask that were chosen and the text it holds. */
export interface Encoded {
  readonly text: string;
  readonly modules: Matrix;
  readonly version: number;
  readonly mask: number;
}

const invalid = (message: string): never => {
  throw new Panic(`Qr.make: ${message}`, undefined);
};

/** Versions 1 to 9, 10 to 26 and 27 to 40 have the same length fields, so the same segments. */
const versionClass = (version: number) => ((version + 7) / 17) | 0;

/** The segments of `text` for a version class, and the bits they take. */
function split(text: string, cls: number, encoding: EncodingType | "mixed" | undefined): { segs: Segment[]; bits: number } {
  const segs: Segment[] = encoding === "mixed" ? segmentText(text, cls) : [{ type: encoding ?? detectType(text), text }];
  let bits = 0;
  for (const { type, text: part } of segs) {
    const info = MODES[type]!;
    const len = type === "byte" ? utf8Length(part) : part.length;
    bits += 4 + info[cls]! + Math.ceil((len * info[4]!) / 6);
  }
  return { segs, bits };
}

/** The longest start of `text` that fits in a version, without cutting a character in half. */
function truncate(text: string, version: number, ecc: ErrorCorrection, encoding: EncodingType | "mixed" | undefined): string {
  const start = (length: number) => {
    const cut = text.charCodeAt(length - 1) >> 10 === 54 && text.charCodeAt(length) >> 10 === 55;
    return text.slice(0, cut ? length - 1 : length);
  };
  // Every character costs at least 10/3 bits (numeric), which bounds the search.
  const limit = capacity(version, ecc).capacity;
  let low = 0, high = Math.min(text.length, Math.floor((limit * 3) / 10));
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (split(start(middle), versionClass(version), encoding).bits <= limit) low = middle;
    else high = middle - 1;
  }
  return start(low);
}

/** Encode `text` as a square symbol without quiet zone. Text that does not fit is cut. */
export function encodeMatrix(text: string, options: EncodeOptions = {}): Encoded {
  const { version, mask, encoding } = options;
  const ecc = options.ecc ?? "medium";
  if (version !== undefined && !(Number.isSafeInteger(version) && version >= 1 && version <= 40)) invalid(`version must be an integer from 1 to 40, got ${version}`);
  if (!ECC_LEVELS.includes(ecc)) invalid(`recovery must be L, M, Q or H, got ${ecc}`);
  if (mask !== undefined && !(Number.isSafeInteger(mask) && mask >= 0 && mask <= 7)) invalid(`mask must be an integer from 0 to 7, got ${mask}`);
  // 'mixed' opts into multiple segments; the default stays one segment in the smallest single mode.
  if (encoding !== undefined && encoding !== "mixed" && !MODES[encoding]) invalid(`encoding must be numeric, alphanumeric, byte or mixed, got ${encoding}`);
  if (encoding === "numeric" || encoding === "alphanumeric") {
    const limit = encoding === "numeric" ? 10 : ALPHANUMERIC.length;
    for (let i = 0; i < text.length; i++) {
      const v = ALNUM_VAL[text.charCodeAt(i)]; // undefined past 127
      if (!(v !== undefined && v >= 0 && v < limit)) invalid(`${encoding} encoding cannot hold ${JSON.stringify(String.fromCodePoint(text.codePointAt(i)!))}`);
    }
  }
  const end = version ?? 40;
  const most = capacity(end, ecc).capacity;
  const fits = text.length * 10 <= most * 3 && split(text, versionClass(end), encoding).bits <= most;
  const held = fits ? text : truncate(text, end, ecc, encoding);
  let ver = version ?? 1;
  let plan = split(held, versionClass(ver), encoding);
  while (plan.bits > capacity(ver, ecc).capacity) {
    ver++;
    if (versionClass(ver) !== versionClass(ver - 1)) plan = split(held, versionClass(ver), encoding);
  }
  const drawn = drawSymbol(ver, ecc, encodeSegments(ver, ecc, plan.segs), mask);
  const { size, words, v } = drawn.symbol;
  const modules: boolean[][] = new Array(size);
  for (let y = 0; y < size; y++) {
    const row: boolean[] = new Array(size);
    const base = y * words;
    for (let x = 0; x < size; x++) row[x] = ((v[base + (x >>> 5)]! >>> (x & 31)) & 1) === 1;
    modules[y] = row;
  }
  return { text: held, modules, version: ver, mask: drawn.mask };
}
