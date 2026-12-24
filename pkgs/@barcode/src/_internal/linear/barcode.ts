import type { Matrix, Range, TextSpan } from "../drawing.ts";
import type { Renderer } from "../../Renderer.ts";
import type { LinearFormat } from "./errors.ts";

/** What an encoder hands to the class that wraps it. */
export interface Encoded {
  /** Alternating bar and space widths in modules, starting with a bar. */
  readonly widths: readonly number[];
  readonly text: string;
}

/** The state and drawing every linear barcode class shares. */
export abstract class LinearBarcode<Format extends LinearFormat> {
  readonly format: Format;
  /** Modules without quiet zone: a single row. */
  readonly modules: Matrix;
  /** Human-readable text, as printed under the bars. EAN and UPC include the check digit. */
  readonly text: string;
  /** Module ranges `[start, end)` of the EAN/UPC guard bars, which extend below the others. Empty for Code 128. */
  readonly guards: readonly Range[];
  readonly #spans: readonly TextSpan[];

  protected constructor(format: Format, encoded: Encoded, guards: readonly Range[], spans: readonly TextSpan[]) {
    this.format = format;
    this.modules = [encoded.widths.flatMap((width, i) => new Array<boolean>(width).fill(i % 2 === 0))];
    this.text = encoded.text;
    this.guards = guards;
    this.#spans = spans;
    Object.freeze(this);
  }

  /** Draw the code, for example with `svg()`. Returns whatever the renderer returns. */
  render<Out>(renderer: Renderer<Out>): Out {
    return renderer.render({ modules: this.modules, finders: [], guards: this.guards, text: this.#spans });
  }
}
