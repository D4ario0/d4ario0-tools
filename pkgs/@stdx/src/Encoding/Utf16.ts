/**
 * Encode strings as UTF-16 bytes, little- or big-endian, and decode bytes back to text. Decoding
 * returns `DecodeError` for odd lengths and unpaired surrogates instead of inserting replacement
 * characters. Little-endian is the default, as Windows, .NET and Excel exports use it.
 *
 * Decoding is implemented here rather than with `TextDecoder("utf-16be")`, whose availability
 * differs between runtimes and ICU builds.
 *
 * @example
 * ```ts
 * import { Utf16 } from "@d4ario0/stdx";
 *
 * Utf16.encode("hé");                     // Uint8Array [104, 0, 233, 0]
 * Utf16.encode("hé", { endian: "be" });   // Uint8Array [0, 104, 0, 233]
 * Utf16.decode(Utf16.encode("hé", { bom: true })).getOrThrow(); // "hé", byte order read from the BOM
 * ```
 *
 * @module
 */

import { Result } from "../Result.ts";
import { TaggedError } from "../Data/TaggedErrors.ts";

/**
 * The bytes were not valid UTF-16: an odd number of bytes, or a surrogate without its pair.
 *
 * @category errors
 */
export class DecodeError extends /* @__PURE__ */ TaggedError("Utf16.DecodeError")<{
  /** Byte offset of the problem. */
  offset: number;
  message: string;
}> {}

/**
 * Byte order of each 16-bit code unit.
 *
 * @category types
 */
export type Endian = "le" | "be";

/**
 * Options for {@link encode}.
 *
 * @category types
 */
export interface EncodeOptions {
  /** Defaults to `"le"`. */
  readonly endian?: Endian;
  /** Write a byte order mark (U+FEFF) first. Defaults to `false`. */
  readonly bom?: boolean;
}

/**
 * Options for {@link decode}.
 *
 * @category types
 */
export interface DecodeOptions {
  /**
   * The byte order. When omitted, a leading byte order mark decides it, and text without one
   * is read as little-endian.
   */
  readonly endian?: Endian;
  /** Return a leading U+FEFF as part of the string instead of dropping it. Defaults to `false`. */
  readonly keepBom?: boolean;
}

const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/**
 * The UTF-16 bytes of a string.
 *
 * @param text - Any string. Unpaired surrogates are written as U+FFFD, as `Utf8.encode` does, so
 *   the output always decodes.
 * @param options - Byte order and whether to write a byte order mark.
 * @returns Two bytes per UTF-16 code unit, plus two for the mark.
 * @example
 * ```ts
 * Utf16.encode("A");                                  // Uint8Array [65, 0]
 * Utf16.encode("A", { endian: "be", bom: true });     // Uint8Array [254, 255, 0, 65]
 * ```
 * @category encoding
 */
export function encode(text: string, options: EncodeOptions = {}): Uint8Array<ArrayBuffer> {
  const little = (options.endian ?? "le") === "le";
  const start = options.bom ? 2 : 0;
  const out = new Uint8Array(start + text.length * 2);
  const view = new DataView(out.buffer);
  if (options.bom) view.setUint16(0, 0xfeff, little);
  for (let i = 0; i < text.length; i++) {
    let unit = text.charCodeAt(i);
    if (isHigh(unit)) {
      if (i + 1 < text.length && isLow(text.charCodeAt(i + 1))) {
        view.setUint16(start + i * 2, unit, little);
        i++;
        unit = text.charCodeAt(i);
      } else unit = 0xfffd;
    } else if (isLow(unit)) unit = 0xfffd;
    view.setUint16(start + i * 2, unit, little);
  }
  return out;
}

/**
 * Decode bytes as strict UTF-16.
 *
 * @param bytes - UTF-16 bytes. The view's visible range is read; the bytes are not modified.
 * @param options - Byte order and byte order mark handling.
 * @returns `Ok` with the string, or `Err` with a {@link DecodeError} for an odd length or an
 *   unpaired surrogate.
 * @example
 * ```ts
 * Utf16.decode(new Uint8Array([0, 104, 0, 233]), { endian: "be" }); // Ok("hé")
 * Utf16.decode(new Uint8Array([0xff, 0xfe, 104, 0]));              // Ok("h"), little-endian from the BOM
 * Utf16.decode(new Uint8Array([0, 0xd8]));                         // Err(DecodeError), lone surrogate
 * ```
 * @category decoding
 */
export const decode = /* @__PURE__ */ Result.fn("Utf16.decode")(function* (bytes: Uint8Array, options: DecodeOptions = {}) {
  if (bytes.length % 2 !== 0) {
    return yield* new DecodeError({ offset: bytes.length - 1, message: "Utf16.decode: odd number of bytes" });
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let little = options.endian !== "be";
  let start = 0;
  if (bytes.length >= 2) {
    const first = (bytes[0]! << 8) | bytes[1]!;
    const marked = options.endian === undefined ? first === 0xfffe || first === 0xfeff
      : first === (options.endian === "le" ? 0xfffe : 0xfeff);
    if (marked) {
      if (options.endian === undefined) little = first === 0xfffe;
      if (!options.keepBom) start = 2;
    }
  }
  const units = new Uint16Array((bytes.length - start) / 2);
  for (let at = start, i = 0; at < bytes.length; at += 2, i++) {
    const unit = view.getUint16(at, little);
    if (isHigh(unit)) {
      const next = at + 2 < bytes.length ? view.getUint16(at + 2, little) : -1;
      if (!isLow(next)) return yield* new DecodeError({ offset: at, message: "Utf16.decode: unpaired high surrogate" });
      units[i] = unit;
      units[++i] = next;
      at += 2;
      continue;
    }
    if (isLow(unit)) return yield* new DecodeError({ offset: at, message: "Utf16.decode: unpaired low surrogate" });
    units[i] = unit;
  }
  // fromCharCode takes the units as arguments; chunk to stay under engine argument limits.
  let text = "";
  for (let i = 0; i < units.length; i += 8192) text += String.fromCharCode(...units.subarray(i, i + 8192));
  return text;
});
