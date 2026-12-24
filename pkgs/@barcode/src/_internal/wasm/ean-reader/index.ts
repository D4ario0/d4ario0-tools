/** The EAN-13, UPC-A and EAN-8 reader (pkgs/_wasm-helpers/ean). One module, so using all three loads it once. */
import { type PixelExports, wasmModule } from "../../reader.ts";
import { base64 } from "./module.ts";

interface Exports extends PixelExports {
  /** `digits`: 13, 12 or 8. Returns the length of the text, or 0. */
  read(digits: number): number;
}

export const ean = /* @__PURE__ */ wasmModule<Exports>(base64);
