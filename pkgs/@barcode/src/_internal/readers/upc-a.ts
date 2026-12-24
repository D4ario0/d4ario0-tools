import { ascii, defineReader } from "../reader.ts";
import { ean } from "../wasm/ean-reader/index.ts";

/**
 * Load the UPC-A reader. Reads the 12 digits, check digit included. EAN-13 codes that do not start with
 * zero are not UPC-A and are not found. It shares its WebAssembly module with `ean13Reader`.
 *
 * The WebAssembly module is compiled once and kept. Reading is synchronous. Codes may be upside
 * down but not sideways, and bars must be dark on light.
 *
 * @example
 * ```ts
 * import { upcAReader } from "@d4ario0/barcode/upc-a";
 *
 * declare const image: ImageData;
 * const reader = await upcAReader();
 * if (reader.ok) reader.value.read(image).map(console.log);
 * ```
 * @category reading
 */
export const upcAReader = /* @__PURE__ */ defineReader("upc_a", "upcAReader", ean, wasm => ascii(wasm, wasm.read(12)));
