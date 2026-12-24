/**
 * Encode text as a QR code. `Qr.make` returns the code, and `render` draws it with a
 * renderer from `@d4ario0/barcode/renderer`.
 *
 * A code holds up to 2,331 bytes of UTF-8 at the default recovery level. **Longer text is cut**, and
 * `qr.text` is what the code holds. See `Qr.make` for the limits.
 *
 * Text is encoded as one segment in the smallest mode that fits (numeric, alphanumeric, or UTF-8
 * bytes) unless `encoding` says otherwise. For binary data pass `Base45.encode(bytes)`: its output
 * is alphanumeric, so it gets the denser mode automatically. To read codes, load {@link qrReader}.
 *
 * @example
 * ```ts
 * import { Qr } from "@d4ario0/barcode";
 * import { svg } from "@d4ario0/barcode/renderer";
 *
 * const qr = Qr.make("https://example.com", { recovery: "Q" });
 * const image = qr.render(svg({ title: "Example link" }));
 * ```
 * @module
 */
import type { Matrix } from "./_internal/drawing.ts";
import { encodeMatrix, type Encoded } from "./_internal/qr/encode.ts";
import type { Renderer } from "./Renderer.ts";

export { InvalidImage, NotFound, Unsupported } from "./_internal/reader.ts";
export { qrReader, type ReadOptions } from "./_internal/readers/qr.ts";
export type { Image, ImageReader, LoadOptions, ReaderLoader } from "./_internal/reader.ts";
export type { Matrix };

/**
 * Error correction level: how much of the symbol can be damaged and still be read, about 7% (`L`),
 * 15% (`M`), 25% (`Q`) and 30% (`H`). Higher levels make larger codes.
 * @category types
 */
export type Recovery = "L" | "M" | "Q" | "H";

/**
 * Options for `Qr.make`.
 * @category configuration
 */
export interface Options {
  /** Defaults to `"M"`. */
  readonly recovery?: Recovery;
  /**
   * Force one mode, or `mixed` to split the text into the cheapest numeric, alphanumeric and byte
   * segments. Defaults to the smallest single mode that holds every character. `numeric` and
   * `alphanumeric` throw for text with other characters, so force them only on text you control.
   */
  readonly encoding?: "numeric" | "alphanumeric" | "byte" | "mixed";
  /** Fix the version (1 to 40, the symbol size). Defaults to the smallest that fits. */
  readonly version?: number;
  /** Fix the mask pattern (0 to 7). Defaults to the one with the lowest penalty score. */
  readonly mask?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
}

const levels = { L: "low", M: "medium", Q: "quartile", H: "high" } as const;

/**
 * An encoded QR code. Create one with `Qr.make`.
 * @category types
 */
export class Qr {
  readonly format = "qr_code";
  /** The text the code holds. Shorter than the text passed to `make` if that did not fit. */
  readonly text: string;
  /** Modules without quiet zone: a square. */
  readonly modules: Matrix;
  /** Symbol size, 1 (21x21 modules) to 40 (177x177). */
  readonly version: number;
  /** Error correction level. */
  readonly recovery: Recovery;
  /** Mask pattern, 0 to 7. */
  readonly mask: number;

  private constructor(recovery: Recovery, encoded: Encoded) {
    this.text = encoded.text;
    this.recovery = recovery;
    this.modules = encoded.modules;
    this.version = encoded.version;
    this.mask = encoded.mask;
    Object.freeze(this);
  }

  /**
   * Encode text. Text that does not fit is cut to what does, never inside a character.
   *
   * The most a code holds, by recovery level:
   *
   * - `L`: 2,953 bytes of UTF-8, 4,296 alphanumeric characters or 7,089 digits
   * - `M`: 2,331, 3,391 or 5,596
   * - `Q`: 1,663, 2,420 or 3,993
   * - `H`: 1,273, 1,852 or 3,057
   *
   * Alphanumeric is digits, uppercase A to Z, space and `$%*+-./:`. A fixed `version` holds less. A cut
   * link or payment code still scans, with the wrong content, so compare `text` when it can be long.
   *
   * @throws `Panic` for an option out of range, or a character the forced `encoding` cannot hold.
   * @example
   * ```ts
   * import { Qr } from "@d4ario0/barcode";
   *
   * declare const note: string;
   * const qr = Qr.make(note);
   * if (qr.text !== note) console.warn("The note was cut");
   * ```
   */
  static make(text: string, options: Options = {}): Qr {
    const { recovery = "M", encoding, version, mask } = options;
    return new Qr(recovery, encodeMatrix(text, { ecc: levels[recovery] ?? recovery, encoding, version, mask }));
  }

  /** Draw the code, for example with `svg()`. Returns whatever the renderer returns. */
  render<Out>(renderer: Renderer<Out>): Out {
    const far = this.modules.length - 7;
    return renderer.render({
      modules: this.modules,
      finders: [{ corner: "topLeft", x: 0, y: 0 }, { corner: "topRight", x: far, y: 0 }, { corner: "bottomLeft", x: 0, y: far }],
      guards: [],
      text: [],
    });
  }
}
