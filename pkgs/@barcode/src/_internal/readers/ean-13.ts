import { ascii, defineReader } from "../reader.ts";
import { ean } from "../wasm/ean-reader/index.ts";

/**
 * Load the EAN-13 reader. Reads the 13 digits, check digit included. A UPC-A code is EAN-13 with a
 * leading zero and is read as such.
 *
 * The WebAssembly module is compiled once and kept. Reading is synchronous. Codes may be upside
 * down but not sideways, and bars must be dark on light.
 *
 * @example
 * ```ts
 * import { ean13Reader } from "@d4ario0/barcode/ean-13";
 *
 * declare const image: ImageData;
 * const reader = await ean13Reader();
 * if (reader.ok) reader.value.read(image).map(console.log);
 * ```
 * @category reading
 */
export const ean13Reader = /* @__PURE__ */ defineReader("ean_13", "ean13Reader", ean, wasm => ascii(wasm, wasm.read(13)));
