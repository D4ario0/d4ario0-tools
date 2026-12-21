/**
 * Encode linear barcodes and render them as SVG or PNG.
 *
 * {@link encode} returns a {@link Code}: one row of modules, the
 * human-readable text with any computed check digit, and the EAN/UPC guard positions. The
 * renderers use all three to print the digits and extend the guard bars. Format names follow
 * the `BarcodeDetector` spec, which `Scanner` in `@d4ario0/barcode/Runtime/Browser` reports, with
 * GS1 and ITF-14 variants that scanners report as their base format (`code_128`, `itf`).
 * Encoders are vendored from `productdevbook/etiket`. For QR codes use `Qr`.
 *
 * @example
 * ```ts
 * import { Barcode } from "@d4ario0/barcode";
 *
 * const code = Barcode.encode("400638133393", { format: "ean_13" }); // check digit appended
 * if (code.ok) {
 *   code.value.text;                                   // "4006381333931"
 *   const svg = Barcode.toSvg(code.value, { barHeight: 60 });
 *   const png = await Barcode.toPng(code.value, { moduleSize: 3 });
 * }
 * ```
 * @module
 */
import { Result } from "@d4ario0/stdx/Result";
import { TaggedError, isError } from "@d4ario0/stdx/Data/TaggedErrors";
import { CheckDigitError } from "./_internal/shims/etiket/errors.ts";
import { encodeCode128 } from "./_internal/shims/etiket/encoders/code128.ts";
import { encodeGS1128 } from "./_internal/shims/etiket/encoders/gs1-128.ts";
import { encodeEAN13, encodeEAN8 } from "./_internal/shims/etiket/encoders/ean.ts";
import { encodeUPCA } from "./_internal/shims/etiket/encoders/upc.ts";
import { encodeITF, encodeITF14 } from "./_internal/shims/etiket/encoders/itf.ts";
import { encodeCode39 } from "./_internal/shims/etiket/encoders/code39.ts";
import {
  toPng as renderPng,
  toSvg as renderSvg,
  type BaseOptions,
  type Layout,
  type LinearOptions,
  type Matrix,
  type Range,
  type SvgOnlyOptions,
  type TextSpan,
} from "./_internal/symbol.ts";

export type { Matrix, Range };

/**
 * Options for {@link toPng}.
 * @category configuration
 */
export interface PngOptions extends BaseOptions, LinearOptions {}

/**
 * Options for {@link toSvg}.
 * @category configuration
 */
export interface SvgOptions extends BaseOptions, LinearOptions, SvgOnlyOptions {}

/**
 * Supported formats.
 * - `code_128`: any ASCII text; logistics and the general-purpose default.
 * - `gs1_128`: Code 128 with GS1 Application Identifiers, `"(01)09501101530003(17)261231"`.
 * - `ean_13`, `ean_8`, `upc_a`: retail. Pass the digits without the check digit to have it
 *   computed, or with it to have it verified.
 * - `itf`: Interleaved 2 of 5, an even number of digits (odd counts get a leading 0).
 * - `itf_14`: ITF for GTIN-14 on cartons, 13 digits or 14 with check digit.
 * - `code_39`: uppercase letters, digits and `-. $/+%`.
 * @category types
 */
export type Format =
  | "code_128" | "gs1_128" | "ean_13" | "ean_8" | "upc_a" | "itf" | "itf_14" | "code_39";

/**
 * Options for {@link encode}.
 * @category configuration
 */
export interface EncodeOptions {
  readonly format: Format;
  /** `code_39` only: append the optional modulo 43 check character. */
  readonly checkDigit?: boolean;
}

/**
 * The value has characters or a length the format cannot encode.
 * @category errors
 */
export class InvalidInput extends /* @__PURE__ */ TaggedError("Barcode.InvalidInput")<{
  format: Format;
  message: string;
  cause: unknown;
}> {}

/**
 * The value includes a check digit that does not match the rest of the digits.
 * @category errors
 */
export class CheckDigitMismatch extends /* @__PURE__ */ TaggedError("Barcode.CheckDigitMismatch")<{
  format: Format;
  message: string;
}> {}

/**
 * An encoded barcode.
 * @category types
 */
export interface Code {
  readonly format: Format;
  /** Modules without quiet zone: a single row. */
  readonly modules: Matrix;
  /**
   * Human-readable text, as printed under the bars: the digits with the computed check digit
   * (EAN, UPC, ITF-14, Code 39 with `checkDigit`), ITF with its padding zero, otherwise the input.
   */
  readonly text: string;
  /** Module ranges `[start, end)` of the EAN/UPC guard bars, which extend below the others. Empty otherwise. */
  readonly guards: readonly Range[];
}

/** Alternating bar/space widths, starting with a bar, to one row of modules. */
const row = (widths: readonly number[]): Matrix => {
  const modules: boolean[] = [];
  widths.forEach((w, i) => { for (let k = 0; k < w; k++) modules.push(i % 2 === 0); });
  return [modules];
};

/** GS1 mod 10 check digit: weights 3, 1, 3, ... from the rightmost digit. */
const gs1Check = (digits: string) => {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) sum += Number(digits[i]) * ((digits.length - i) % 2 === 1 ? 3 : 1);
  return String((10 - (sum % 10)) % 10);
};

const CODE39 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%";
const code39Check = (text: string) => CODE39[[...text].reduce((sum, ch) => sum + CODE39.indexOf(ch), 0) % 43]!;

// Guard ranges in modules. UPC-A also extends the bars of its first and last digit.
const EAN13_GUARDS: readonly Range[] = [[0, 3], [45, 50], [92, 95]];
const EAN8_GUARDS: readonly Range[] = [[0, 3], [31, 36], [64, 67]];
const UPCA_GUARDS: readonly Range[] = [[0, 10], [45, 50], [85, 95]];

const retail = (format: Format, result: { bars: number[]; digits: string }, guards: readonly Range[]): Code =>
  ({ format, modules: row(result.bars), text: result.digits, guards });

const encoders: Record<Format, (value: string, options: EncodeOptions) => Code> = {
  code_128: v => ({ format: "code_128", modules: row(encodeCode128(v)), text: v, guards: [] }),
  gs1_128: v => ({ format: "gs1_128", modules: row(encodeGS1128(v)), text: v, guards: [] }),
  ean_13: v => retail("ean_13", encodeEAN13(v), EAN13_GUARDS),
  ean_8: v => retail("ean_8", encodeEAN8(v), EAN8_GUARDS),
  upc_a: v => retail("upc_a", encodeUPCA(v), UPCA_GUARDS),
  itf: v => ({ format: "itf", modules: row(encodeITF(v)), text: v.length % 2 === 0 ? v : `0${v}`, guards: [] }),
  itf_14: v => ({ format: "itf_14", modules: row(encodeITF14(v)), text: v.length === 13 ? v + gs1Check(v) : v, guards: [] }),
  code_39: (v, o) => ({
    format: "code_39",
    modules: row(encodeCode39(v, { checkDigit: o.checkDigit ?? false })),
    text: o.checkDigit ? v + code39Check(v) : v,
    guards: [],
  }),
};

/**
 * Encode `value` as a {@link Code}: one row of modules without quiet zone,
 * the human-readable text and the guard positions.
 * @category encoding
 */
export const encode = /* @__PURE__ */ (/* @__PURE__ */ Result.fn("Barcode.encode"))(function* (value: string, options: EncodeOptions) {
  const { format } = options;
  const op = this.name;
  return yield* Result.try((): Code => encoders[format](value, options), cause => {
    const message = `${op}: ${isError(cause) ? cause.message : String(cause)}`;
    if (cause instanceof CheckDigitError) return new CheckDigitMismatch({ format, message });
    return new InvalidInput({ format, message, cause });
  });
});

/** Where the digits of a retail symbol go, in modules from its left edge. Digits are 7 modules wide. */
const retailText = (code: Code): readonly TextSpan[] => {
  const t = code.text;
  switch (code.format) {
    case "ean_13":
      return [{ text: t.slice(0, 1), center: -6 }, { text: t.slice(1, 7), center: 24 }, { text: t.slice(7), center: 71 }];
    case "ean_8":
      return [{ text: t.slice(0, 4), center: 17 }, { text: t.slice(4), center: 50 }];
    case "upc_a":
      return [
        { text: t.slice(0, 1), center: -6 },
        { text: t.slice(1, 6), center: 27.5 },
        { text: t.slice(6, 11), center: 67.5 },
        { text: t.slice(11), center: 101 },
      ];
    default:
      return [{ text: t, center: (code.modules[0]?.length ?? 0) / 2 }];
  }
};

const layout = (code: Code): Layout => ({
  modules: code.modules,
  guards: code.guards,
  text: code.modules.length === 1 ? retailText(code) : [],
  bearers: code.format === "itf_14",
});

/**
 * Render a code as an SVG string. Linear symbols get `barHeight`, the human-readable text and,
 * for ITF-14, bearer bars.
 * @throws `Panic` on a non-rectangular matrix or invalid sizes.
 * @category rendering
 */
export const toSvg = (code: Code, options?: SvgOptions): string => renderSvg("Barcode.toSvg", layout(code), options);

/**
 * Render a code as PNG bytes at 1 bit per pixel, with the same layout as {@link toSvg}. The text
 * uses a built-in 5x7 pixel font covering printable ASCII; other characters print as `?`.
 * @throws `Panic` on a non-rectangular matrix, a non-integer `moduleSize` or an unparseable color.
 * @category rendering
 */
export const toPng = (code: Code, options?: PngOptions) => renderPng("Barcode.toPng", layout(code), options);
