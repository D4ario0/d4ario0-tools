/**
 * EAN-13, the barcode on retail products. `Ean13.make` encodes the digits and `render` draws them
 * with a renderer from `@d4ario0/barcode/renderer`.
 *
 * @example
 * ```ts
 * import { Ean13 } from "@d4ario0/barcode/ean-13";
 * import { svg } from "@d4ario0/barcode/renderer";
 *
 * const code = Ean13.make("400638133393"); // check digit appended
 * if (code.ok) {
 *   code.value.text; // "4006381333931"
 *   code.value.render(svg({ barHeight: 60 }));
 * }
 * ```
 * @module
 */
import type { Result } from "@d4ario0/stdx/result";
import { LinearBarcode, type Encoded } from "./_internal/linear/barcode.ts";
import { encodeEan } from "./_internal/linear/ean.ts";
import { CheckDigitMismatch, InvalidInput } from "./_internal/linear/errors.ts";

export { CheckDigitMismatch, InvalidInput };
export { InvalidImage, NotFound, Unsupported } from "./_internal/reader.ts";
export { ean13Reader } from "./_internal/readers/ean-13.ts";
export type { Image, ImageReader, LoadOptions, ReaderLoader } from "./_internal/reader.ts";
export type { Matrix, Range } from "./_internal/drawing.ts";

/**
 * An encoded EAN-13 barcode. Create one with `Ean13.make`.
 * @category types
 */
export class Ean13 extends LinearBarcode<"ean_13"> {
  private constructor(encoded: Encoded) {
    const { text } = encoded;
    super("ean_13", encoded, [[0, 3], [45, 50], [92, 95]], [
      { text: text.slice(0, 1), center: -6 },
      { text: text.slice(1, 7), center: 24 },
      { text: text.slice(7), center: 71 },
    ]);
  }

  /**
   * Encode 12 digits, or 13 with the check digit.
   * @returns `CheckDigitMismatch` if the 13th digit is wrong, or `InvalidInput` for anything else
   * than 12 or 13 digits.
   */
  static make(digits: string): Result<Ean13, InvalidInput | CheckDigitMismatch> {
    return encodeEan("ean_13", "Ean13.make", digits).map(encoded => new Ean13(encoded));
  }
}
