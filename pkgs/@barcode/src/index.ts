/**
 * Encode QR codes and linear barcodes, render them as SVG or PNG, and decode QR
 * codes from pixels. Reading from a camera is `Scanner` in `@d4ario0/barcode/Runtime/Browser`.
 *
 * - {@link Qr} encodes, renders and decodes QR codes.
 * - {@link Base45} encodes bytes and text for QR alphanumeric mode (RFC 9285).
 * - {@link Barcode} encodes and renders Code 128, GS1-128, EAN, UPC, ITF and Code 39.
 *
 * @example
 * ```ts
 * import { Qr } from "@d4ario0/barcode";
 *
 * const svg = Qr.encode("https://example.com").map(matrix => Qr.toSvg(matrix)); // Result<string, _>
 * ```
 * @packageDocumentation
 */
/** Encode QR codes, render them as SVG or PNG, and decode them from pixels. */
export * as Qr from "./Qr.ts";
/** Encode linear barcodes and render them as SVG or PNG. */
export * as Barcode from "./Barcode.ts";
/** Encode and decode RFC 9285 base45, the QR alphanumeric payload encoding. */
export * as Base45 from "./Base45.ts";
