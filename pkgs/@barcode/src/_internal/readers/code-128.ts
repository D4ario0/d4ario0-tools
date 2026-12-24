import { ascii, defineReader } from "../reader.ts";
import { code128 } from "../wasm/code128-reader/index.ts";

/**
 * Load the Code 128 reader. Reads GS1-128 codes too: the leading FNC1 is dropped and later ones read as
 * the group separator, `\x1d`. Codes with characters above 127 are not found.
 *
 * The WebAssembly module is compiled once and kept. Reading is synchronous. Codes may be upside
 * down but not sideways, and bars must be dark on light.
 *
 * @example
 * ```ts
 * import { code128Reader } from "@d4ario0/barcode/code-128";
 *
 * declare const image: ImageData;
 * const reader = await code128Reader();
 * if (reader.ok) reader.value.read(image).map(console.log);
 * ```
 * @category reading
 */
export const code128Reader = /* @__PURE__ */ defineReader("code_128", "code128Reader", code128, wasm => ascii(wasm, wasm.read()));
