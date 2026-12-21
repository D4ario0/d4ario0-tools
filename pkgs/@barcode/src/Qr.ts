/**
 * Encode text as a QR code module matrix, render it as SVG or PNG, and decode QR codes from RGBA pixels.
 *
 * Text is encoded as one segment in the smallest mode that fits (numeric, alphanumeric, or UTF-8
 * bytes) unless `encoding` says otherwise. `Base45` output is alphanumeric, so Base45
 * payloads get the denser mode automatically. Encoding and decoding are ported from
 * `paulmillr/qr`. Reading from a camera is `Scanner` in `@d4ario0/barcode/Runtime/Browser`, with
 * `Camera` from `@d4ario0/stdx/Runtime/Browser`.
 *
 * @example
 * ```ts
 * import { Qr } from "@d4ario0/barcode";
 *
 * const svg = Qr.encode("https://example.com", { ecc: "quartile" })
 *   .map(matrix => Qr.toSvg(matrix, { title: "Example link" }));
 *
 * // PNG works without a canvas, so it also runs on the server.
 * const matrix = Qr.encode("https://example.com");
 * const png = matrix.ok ? await Qr.toPng(matrix.value, { moduleSize: 8 }) : matrix;
 * ```
 * @module
 */
import { Result } from "@d4ario0/stdx/Result";
import { encodeMatrix } from "./_internal/qr/encode.ts";
import { DataTooLong, InvalidImage, InvalidInput, NotFound } from "./_internal/qr/errors.ts";
import { decodeQR } from "./_internal/qr/decode.ts";
import { toPng as renderPng, toSvg as renderSvg, type BaseOptions, type Matrix } from "./_internal/symbol.ts";

export type { Matrix };

/**
 * Options for {@link toPng}: `moduleSize` (an integer here), `quietZone`, `color`, `background`.
 * @category configuration
 */
export interface PngOptions extends BaseOptions {}

/**
 * Options for {@link toSvg}.
 * @category configuration
 */
export interface SvgOptions extends BaseOptions {
  /** Accessible name, written as `<title>` and `aria-label`. */
  readonly title?: string;
}

/**
 * Error correction level: how much of the symbol can be damaged and still decode
 * (about 7%, 15%, 25% and 30%).
 * @category types
 */
export type ErrorCorrection = "low" | "medium" | "quartile" | "high";

/**
 * Options for {@link encode}.
 * @category configuration
 */
export interface EncodeOptions {
  /** Defaults to `medium`. */
  readonly ecc?: ErrorCorrection;
  /**
   * Force one mode, or `mixed` to split the text into the cheapest numeric, alphanumeric and byte
   * segments. Defaults to the smallest single mode that holds every character.
   */
  readonly encoding?: "numeric" | "alphanumeric" | "byte" | "mixed";
  /** Fix the version (1 to 40, the symbol size). Defaults to the smallest that fits. */
  readonly version?: number;
  /** Fix the mask pattern (0 to 7). Defaults to the one with the lowest penalty score. */
  readonly mask?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
}

export { DataTooLong, InvalidInput };

/**
 * Encode `text` as a square module matrix without quiet zone.
 * @category encoding
 */
export const encode = /* @__PURE__ */ (/* @__PURE__ */ Result.fn("Qr.encode"))(function* (text: string, options: EncodeOptions = {}) {
  return yield* encodeMatrix(text, options);
});

/**
 * Render a matrix as an SVG string. Pure string output, so it works on the server too.
 * @throws `Panic` on a non-rectangular matrix or invalid sizes.
 * @category rendering
 */
export const toSvg = (matrix: Matrix, options?: SvgOptions): string =>
  renderSvg("Qr.toSvg", { modules: matrix }, options);

/**
 * Render a matrix as PNG bytes at 1 bit per pixel. Pass them to `Url.dataUrl("image/png", bytes)`
 * for an `<img src>`, or write them to a file.
 * @throws `Panic` on a non-rectangular matrix, a non-integer `moduleSize` or an unparseable color.
 * @category rendering
 */
export const toPng = (matrix: Matrix, options?: PngOptions) => renderPng("Qr.toPng", { modules: matrix }, options);

/**
 * Pixels in the shape of `ImageData`: RGBA (or RGB) bytes, row-major.
 * @category types
 */
export interface Image {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array | Uint8ClampedArray;
}

/**
 * Options for {@link decode}.
 * @category configuration
 */
export interface DecodeOptions {
  /** Retry effort: 1 does only mandatory work, `Infinity` tries every hypothesis. */
  readonly effort?: number;
  /** Milliseconds for optional retries. Defaults to one 60 FPS frame, right for camera frames. */
  readonly timeLimit?: number;
}

export { InvalidImage, NotFound };

/**
 * Decode the first QR code in an image. For photos and uploads pass
 * `{ effort: Infinity, timeLimit: Infinity }`. Images rendered at 1 px per module are too small;
 * scale them up at least 2x.
 * @category decoding
 */
export const decode = /* @__PURE__ */ (/* @__PURE__ */ Result.fn("Qr.decode"))(function* (image: Image, options: DecodeOptions = {}) {
  return yield* decodeQR(image, options);
});
