import { ascii, defineReader } from "../reader.ts";
import { ean } from "../wasm/ean-reader/index.ts";

/**
 * Load the EAN-8 reader. Reads the 8 digits, check digit included.
 *
 * The WebAssembly module is compiled once and kept. Reading is synchronous. Codes may be upside
 * down but not sideways, and bars must be dark on light.
 *
 * @example
 * ```ts
 * import { ean8Reader } from "@d4ario0/barcode/ean-8";
 *
 * declare const image: ImageData;
 * const reader = await ean8Reader();
 * if (reader.ok) reader.value.read(image).map(console.log);
 * ```
 * @category reading
 */
export const ean8Reader = /* @__PURE__ */ defineReader("ean_8", "ean8Reader", ean, wasm => ascii(wasm, wasm.read(8)));
