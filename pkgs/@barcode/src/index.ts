/**
 * Encode QR codes, Code 128, EAN-13, EAN-8 and UPC-A, and draw them as SVG, PNG or terminal text.
 *
 * Readers are not exported here, so that this entry never brings one: load `qrReader`,
 * `code128Reader`, `ean13Reader`, `ean8Reader` or `upcAReader` from the subpath of its format.
 * Reading from a camera is `Reader` and `Scanner` in `@d4ario0/barcode/browser`.
 *
 * @example
 * ```ts
 * import { Qr } from "@d4ario0/barcode";
 * import { svg } from "@d4ario0/barcode/renderer";
 *
 * const image = Qr.make("https://example.com").flatMap(qr => qr.render(svg()));
 * ```
 * @packageDocumentation
 */
/** Encode text as a QR code. */
export { Qr } from "./Qr.ts";
/** Encode ASCII text as a Code 128 barcode. */
export { Code128 } from "./Code128.ts";
/** Encode 12 digits as an EAN-13 barcode. */
export { Ean13 } from "./Ean13.ts";
/** Encode 7 digits as an EAN-8 barcode. */
export { Ean8 } from "./Ean8.ts";
/** Encode 11 digits as a UPC-A barcode. */
export { UpcA } from "./UpcA.ts";
/** Draw a code as SVG, PNG or terminal text. */
export * as Renderer from "./Renderer.ts";
/** Encode and decode RFC 9285 base45, the QR alphanumeric payload encoding. */
export * as Base45 from "./Base45.ts";
