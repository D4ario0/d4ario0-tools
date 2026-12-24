/**
 * UPC-A, the barcode on retail products in North America. `UpcA.make` encodes the digits and
 * `render` draws them with a renderer from `@d4ario0/barcode/renderer`.
 *
 * The bars are those of the EAN-13 code with a leading zero; only the printed digits differ.
 *
 * @example
 * ```ts
 * import { UpcA } from "@d4ario0/barcode/upc-a";
 * import { svg } from "@d4ario0/barcode/renderer";
 *
 * const image = UpcA.make("03600029145").flatMap(code => code.render(svg())); // draws 036000291452
 * ```
 * @module
 */
import type { Result } from "@d4ario0/stdx/result";
import { LinearBarcode, type Encoded } from "./_internal/linear/barcode.ts";
import { encodeEan } from "./_internal/linear/ean.ts";
import { CheckDigitMismatch, InvalidInput } from "./_internal/linear/errors.ts";

export { CheckDigitMismatch, InvalidInput };
export { InvalidImage, NotFound, Unsupported } from "./_internal/reader.ts";
export { upcAReader } from "./_internal/readers/upc-a.ts";
export type { Image, ImageReader, LoadOptions, ReaderLoader } from "./_internal/reader.ts";
export type { Matrix, Range } from "./_internal/drawing.ts";

/**
 * An encoded UPC-A barcode. Create one with `UpcA.make`.
 * @category types
 */
export class UpcA extends LinearBarcode<"upc_a"> {
  private constructor(encoded: Encoded) {
    const { text } = encoded;
    // The bars of the first and last digit are as long as the guards.
    super("upc_a", encoded, [[0, 10], [45, 50], [85, 95]], [
      { text: text.slice(0, 1), center: -6 },
      { text: text.slice(1, 6), center: 27.5 },
      { text: text.slice(6, 11), center: 67.5 },
      { text: text.slice(11), center: 101 },
    ]);
  }

  /**
   * Encode 11 digits, or 12 with the check digit.
   * @returns `CheckDigitMismatch` if the 12th digit is wrong, or `InvalidInput` for anything else
   * than 11 or 12 digits.
   */
  static make(digits: string): Result<UpcA, InvalidInput | CheckDigitMismatch> {
    return encodeEan("upc_a", "UpcA.make", digits).map(encoded => new UpcA(encoded));
  }
}
