/** The QR code reader (pkgs/_wasm-helpers/qr). */
import { type PixelExports, wasmModule } from "../../reader.ts";
import { base64 } from "./module.ts";

interface Exports extends PixelExports {
  /**
   * Bit n of `charsets`: ECI n can be decoded here. Returns the length of the segments at
   * `output()`, -1 if there is nothing left to try, or -2 if `retry` may find a code.
   */
  read(charsets: number): number;
  /** One more attempt, with the same results. */
  retry(): number;
}

export const qr = /* @__PURE__ */ wasmModule<Exports>(base64);
