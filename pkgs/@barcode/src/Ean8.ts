/**
 * EAN-8, the short retail barcode for small packages. `Ean8.make` encodes the digits and `render`
 * draws them with a renderer from `@d4ario0/barcode/renderer`.
 *
 * @example
 * ```ts
 * import { Ean8 } from "@d4ario0/barcode/ean-8";
 * import { svg } from "@d4ario0/barcode/renderer";
 *
 * const image = Ean8.make("9638507").flatMap(code => code.render(svg())); // draws 96385074
 * ```
 * @module
 */
import type { Result } from "@d4ario0/stdx/result";
import { LinearBarcode, type Encoded } from "./_internal/linear/barcode.ts";
import { encodeEan } from "./_internal/linear/ean.ts";
import { CheckDigitMismatch, InvalidInput } from "./_internal/linear/errors.ts";

export { CheckDigitMismatch, InvalidInput };
export { InvalidImage, NotFound, Unsupported } from "./_internal/reader.ts";
export { ean8Reader } from "./_internal/readers/ean-8.ts";
export type { Image, ImageReader, LoadOptions, ReaderLoader } from "./_internal/reader.ts";
export type { Matrix, Range } from "./_internal/drawing.ts";

/**
 * An encoded EAN-8 barcode. Create one with `Ean8.make`.
 * @category types
 */
export class Ean8 extends LinearBarcode<"ean_8"> {
  private constructor(encoded: Encoded) {
    const { text } = encoded;
    super("ean_8", encoded, [[0, 3], [31, 36], [64, 67]], [
      { text: text.slice(0, 4), center: 17 },
      { text: text.slice(4), center: 50 },
    ]);
  }

  /**
   * Encode 7 digits, or 8 with the check digit.
   * @returns `CheckDigitMismatch` if the 8th digit is wrong, or `InvalidInput` for anything else
   * than 7 or 8 digits.
   */
  static make(digits: string): Result<Ean8, InvalidInput | CheckDigitMismatch> {
    return encodeEan("ean_8", "Ean8.make", digits).map(encoded => new Ean8(encoded));
  }
}
