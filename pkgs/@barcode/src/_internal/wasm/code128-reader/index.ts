/** The Code 128 reader (pkgs/_wasm-helpers/code128). */
import { type PixelExports, wasmModule } from "../../reader.ts";
import { base64 } from "./module.ts";

interface Exports extends PixelExports {
  /** Returns the length of the text, or 0. */
  read(): number;
}

export const code128 = /* @__PURE__ */ wasmModule<Exports>(base64);
