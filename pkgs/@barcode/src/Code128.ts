/**
 * Code 128, the general-purpose barcode for ASCII text: logistics labels, serial numbers, tickets.
 * `Code128.make` encodes the text in the fewest symbols and `render` draws it with a renderer from
 * `@d4ario0/barcode/renderer`.
 *
 * GS1-128 (Code 128 with FNC1 and application identifiers) cannot be written, only read.
 *
 * @example
 * ```ts
 * import { Code128 } from "@d4ario0/barcode/code-128";
 * import { svg } from "@d4ario0/barcode/renderer";
 *
 * const image = Code128.make("SN-20931").flatMap(code => code.render(svg({ barHeight: 40 })));
 * ```
 * @module
 */
import type { Result } from "@d4ario0/stdx/result";
import { LinearBarcode, type Encoded } from "./_internal/linear/barcode.ts";
import { encodeCode128 } from "./_internal/linear/code128.ts";
import { InvalidInput } from "./_internal/linear/errors.ts";

export { InvalidInput };
export { InvalidImage, NotFound, Unsupported } from "./_internal/reader.ts";
export { code128Reader } from "./_internal/readers/code-128.ts";
export type { Image, ImageReader, LoadOptions, ReaderLoader } from "./_internal/reader.ts";
export type { Matrix, Range } from "./_internal/drawing.ts";

/**
 * An encoded Code 128 barcode. Create one with `Code128.make`.
 * @category types
 */
export class Code128 extends LinearBarcode<"code_128"> {
  private constructor(encoded: Encoded) {
    const modules = encoded.widths.reduce((sum, width) => sum + width, 0);
    super("code_128", encoded, [], [{ text: encoded.text, center: modules / 2 }]);
  }

  /**
   * Encode ASCII text, control characters included.
   * @returns `InvalidInput` if the text is empty or has a character above 127.
   */
  static make(text: string): Result<Code128, InvalidInput> {
    return encodeCode128("Code128.make", text).map(encoded => new Code128(encoded));
  }
}
