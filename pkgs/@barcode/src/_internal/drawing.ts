/**
 * What an encoded symbol hands to a renderer, and the geometry the built-in renderers share.
 */
import { Result } from "@d4ario0/stdx/result";
import { TaggedError } from "@d4ario0/stdx/tagged-errors";

/**
 * Modules of a symbol, row-major: `matrix[y][x]` is `true` for a dark module. Linear barcodes are a
 * single row. No quiet zone is included; renderers add it.
 * @category types
 */
export type Matrix = readonly (readonly boolean[])[];

/**
 * A module range `[start, end)` of a linear symbol.
 * @category types
 */
export type Range = readonly [start: number, end: number];

/**
 * Human-readable text centered at `center`, in modules from the symbol's left edge.
 * @category types
 */
export interface TextSpan {
  readonly text: string;
  readonly center: number;
}

/**
 * Which corner of a QR code a finder pattern is in.
 * @category types
 */
export type CornerName = "topLeft" | "topRight" | "bottomLeft";

/**
 * A 7x7 finder pattern, by its top-left module.
 * @category types
 */
export interface Finder {
  readonly corner: CornerName;
  readonly x: number;
  readonly y: number;
}

/**
 * An encoded symbol as plain data, ready to be drawn.
 * @category types
 */
export interface Drawing {
  readonly modules: Matrix;
  /** Finder patterns of a QR code. Empty for barcodes. */
  readonly finders: readonly Finder[];
  /** Ranges whose bars extend into the text band (EAN/UPC guards). Empty for QR codes. */
  readonly guards: readonly Range[];
  /** Human-readable text of a barcode. Empty for QR codes. */
  readonly text: readonly TextSpan[];
}

/**
 * A renderer option is out of range, or the drawing is not a rectangle.
 * @category errors
 */
export class InvalidOptions extends /* @__PURE__ */ TaggedError("Renderer.InvalidOptions")<{
  option: string;
  message: string;
}> {}

/** Layout options shared by the image renderers. */
export interface LayoutOptions {
  /** Quiet zone around the symbol, in modules. Defaults to 4 for QR codes and 11 for barcodes (EAN's left margin). */
  readonly quietZone?: number;
  /** Barcodes only: bar height, in modules. Defaults to 50. */
  readonly barHeight?: number;
  /**
   * Barcodes only: print the human-readable text under the bars. Defaults to `true`. EAN and UPC
   * put the digits between extended guard bars, with the leading (and UPC-A trailing) digit in the
   * quiet zone.
   */
  readonly showText?: boolean;
}

export type Rect = readonly [x: number, y: number, w: number, h: number];

export interface Geometry {
  /** Canvas size in modules. */
  readonly width: number;
  readonly height: number;
  /** Where the symbol's first module is on the canvas. */
  readonly origin: readonly [x: number, y: number];
  /** Dark rectangles in canvas modules, all on integer coordinates. */
  readonly rects: readonly Rect[];
  /** Text with its left edge and top in canvas modules. */
  readonly text: readonly { readonly text: string; readonly left: number; readonly top: number }[];
}

// Text metrics in modules. The PNG font is 5x7 pixels on a 6-pixel advance with one pixel per
// module, and the SVG font size is picked to match: monospace advances 0.6em and digits are
// about 0.7em tall, so 10 gives a 6-module advance and 7-module digits.
export const GLYPH_W = 5;
export const GLYPH_H = 7;
export const ADVANCE = 6;
export const FONT_SIZE = 10;
const TEXT_GAP = 2;
const GUARD_DROP = 5;

export const invalid = (option: string, message: string): Result<never, InvalidOptions> =>
  Result.error(new InvalidOptions({ option, message }));

/** A finite number above zero. */
export const positive = (option: string, v: number): Result<number, InvalidOptions> =>
  Number.isFinite(v) && v > 0 ? Result.ok(v) : invalid(option, `${option} must be a positive number, got ${v}`);

export const isLinear = (drawing: Drawing) => drawing.modules.length === 1;

/** Default module size, in px. */
export const defaultModuleSize = (drawing: Drawing) => isLinear(drawing) ? 2 : 4;

/** Check the matrix and the quiet zone, and return the quiet zone. */
export function checkSymbol(drawing: Drawing, quietZone: number | undefined): Result<number, InvalidOptions> {
  const cols = drawing.modules[0]?.length ?? 0;
  if (cols === 0 || drawing.modules.some(row => row.length !== cols)) return invalid("modules", "modules must be a non-empty rectangle");
  const quiet = quietZone ?? (isLinear(drawing) ? 11 : 4);
  return Number.isInteger(quiet) && quiet >= 0 ? Result.ok(quiet) : invalid("quietZone", `quietZone must be a non-negative integer, got ${quiet}`);
}

// C0 controls and DEL are not valid XML and have no glyph.
const printable = (text: string) => text.replace(/[\u0000-\u001f\u007f]/g, " ");

export const textWidth = (text: string) => [...text].length * ADVANCE - (ADVANCE - GLYPH_W);

/** Lay the symbol out on a canvas. Modules for which `skip` returns true are left out of `rects`. */
export function geometry(
  drawing: Drawing,
  options: LayoutOptions,
  skip: (x: number, y: number) => boolean = () => false,
): Result<Geometry, InvalidOptions> {
  const matrix = drawing.modules;
  const rows = matrix.length;
  const cols = matrix[0]?.length ?? 0;
  const checked = checkSymbol(drawing, options.quietZone);
  if (!checked.ok) return checked;
  const quiet = checked.value;
  const linear = isLinear(drawing);
  const barHeight = linear ? options.barHeight ?? 50 : 1;
  if (!Number.isInteger(barHeight) || barHeight < 1) return invalid("barHeight", `barHeight must be a positive integer, got ${barHeight}`);
  const spans = linear && (options.showText ?? true) ? drawing.text.filter(s => s.text.length > 0) : [];
  const drop = spans.length > 0 && drawing.guards.length ? GUARD_DROP : 0;
  const inGuard = (x: number) => drop > 0 && drawing.guards.some(([s, e]) => x >= s && x < e);

  // Symbol coordinates: the first module is at (0, 0).
  const rects: Rect[] = [];
  matrix.forEach((row, y) => {
    for (let x = 0; x < cols; x++) {
      if (!row[x] || skip(x, y)) continue;
      const tall = inGuard(x);
      const start = x;
      // One rectangle per horizontal run of equal-height dark modules keeps the output small.
      while (x + 1 < cols && row[x + 1] && !skip(x + 1, y) && inGuard(x + 1) === tall) x++;
      rects.push([start, y * barHeight, x - start + 1, barHeight + (tall ? drop : 0)]);
    }
  });

  let left = -quiet;
  let right = cols + quiet;
  let bottom = rows * barHeight + drop;
  const textTop = barHeight + TEXT_GAP;
  const text = spans.map(span => {
    const t = printable(span.text);
    const w = textWidth(t);
    const l = span.center - w / 2;
    left = Math.min(left, Math.floor(l));
    right = Math.max(right, Math.ceil(l + w));
    return { text: t, left: l, top: textTop };
  });
  if (text.length > 0) bottom = Math.max(bottom, textTop + GLYPH_H);
  const top = -quiet;
  bottom += quiet;

  return Result.ok({
    width: right - left,
    height: bottom - top,
    origin: [-left, -top],
    rects: rects.map(([x, y, w, h]) => [x - left, y - top, w, h]),
    text: text.map(t => ({ ...t, left: t.left - left, top: t.top - top })),
  });
}
