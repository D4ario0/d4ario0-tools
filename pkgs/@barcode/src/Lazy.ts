/**
 * The same readers as in the subpath of each format, downloaded when they are first loaded. Use these
 * for camera scanning: `Scanner.detector` and `Reader` load readers only when the browser's own
 * `BarcodeDetector` lacks one of the formats, so visitors whose browser has them all download nothing.
 *
 * Your bundler has to support dynamic `import()` with code splitting. Without it the readers end up
 * in the main bundle.
 *
 * @example
 * ```ts
 * import { Reader } from "@d4ario0/barcode/browser";
 * import { ean13Reader, qrReader } from "@d4ario0/barcode/lazy";
 *
 * declare const video: HTMLVideoElement;
 * const reader = Reader.create(video, {
 *   readers: [qrReader, ean13Reader],
 *   onScan: ({ format, value }) => console.log(format, value),
 * });
 * ```
 * @module
 */
import { Result } from "@d4ario0/stdx/result";
import { isError } from "@d4ario0/stdx/tagged-errors";
import { Unsupported, type LoadOptions, type ReadableFormat, type ReaderLoader } from "./_internal/reader.ts";
import type { ReadOptions } from "./_internal/readers/qr.ts";

export { Unsupported };
export type { ImageReader, LoadOptions, ReaderLoader } from "./_internal/reader.ts";

// The chunks hold only the reader: importing `Qr.ts` here would bring the encoder along.
/** `download` runs again after a failure, so a visitor who was offline can retry. */
const lazy = <Format extends ReadableFormat, Options>(
  format: Format, name: string, download: () => Promise<ReaderLoader<Format, Options>>,
): ReaderLoader<Format, Options> => Object.assign(
  Result.fn(name)(async function* (options?: LoadOptions) {
    const load = yield* Result.try(download, cause => new Unsupported({
      format, message: `${name}: cannot download the reader: ${isError(cause) ? cause.message : String(cause)}`, cause,
    }));
    return yield* load(options);
  }),
  { format },
);

/** The QR code reader, downloaded on first use. @category reading */
export const qrReader: ReaderLoader<"qr_code", ReadOptions> =
  /* @__PURE__ */ lazy("qr_code", "qrReader", () => import("./_internal/readers/qr.ts").then(m => m.qrReader));
/** The Code 128 reader, downloaded on first use. @category reading */
export const code128Reader = /* @__PURE__ */ lazy("code_128", "code128Reader", () => import("./_internal/readers/code-128.ts").then(m => m.code128Reader));
/** The EAN-13 reader, downloaded on first use. @category reading */
export const ean13Reader = /* @__PURE__ */ lazy("ean_13", "ean13Reader", () => import("./_internal/readers/ean-13.ts").then(m => m.ean13Reader));
/** The EAN-8 reader, downloaded on first use. @category reading */
export const ean8Reader = /* @__PURE__ */ lazy("ean_8", "ean8Reader", () => import("./_internal/readers/ean-8.ts").then(m => m.ean8Reader));
/** The UPC-A reader, downloaded on first use. @category reading */
export const upcAReader = /* @__PURE__ */ lazy("upc_a", "upcAReader", () => import("./_internal/readers/upc-a.ts").then(m => m.upcAReader));
