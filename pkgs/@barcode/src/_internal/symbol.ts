/**
 * SVG and PNG rendering shared by `Qr` and `Barcode`. Both renderers draw the same geometry,
 * computed once in module units by {@link geometry}.
 */
import { Panic } from "@d4ario0/stdx/Data/TaggedErrors";
import { Element } from "@d4ario0/stdx/Encoding/Xml";
import { encodeIndexed, type Rgba } from "@d4ario0/stdx/Encoding/Png";

/**
 * Modules of a symbol, row-major: `matrix[y][x]` is `true` for a dark module. Linear barcodes are a
 * single row. No quiet zone is included; renderers add it.
 */
export type Matrix = readonly (readonly boolean[])[];

/** A module range `[start, end)` of a linear symbol. */
export type Range = readonly [start: number, end: number];

/** Human-readable text centered at `center`, in modules from the symbol's left edge. */
export interface TextSpan {
  readonly text: string;
  readonly center: number;
}

/** What a renderer draws: the modules plus the linear extras. */
export interface Layout {
  readonly modules: Matrix;
  /** Ranges whose bars extend into the text band (EAN/UPC guards). */
  readonly guards?: readonly Range[];
  readonly text?: readonly TextSpan[];
  /** Default for {@link LinearOptions.bearers}. */
  readonly bearers?: boolean;
}

/** Options shared by every symbol and output format. */
export interface BaseOptions {
  /** Size of one module, in px. Defaults to 4 for 2D and 2 for linear. PNG needs an integer. */
  readonly moduleSize?: number;
  /** Quiet zone around the symbol, in modules. Defaults to 4 for 2D and 11 for linear (EAN's left margin). */
  readonly quietZone?: number;
  /**
   * Fill of dark modules. Defaults to `#000`. SVG takes any CSS color, so `currentColor` follows
   * the surrounding text. PNG takes `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`.
   */
  readonly color?: string;
  /** Background fill, or `transparent` for none. Defaults to `#fff`; scanners need contrast. Same formats as `color`. */
  readonly background?: string;
}

/** Options for linear symbols. Ignored for QR codes. */
export interface LinearOptions {
  /** Bar height, in modules. Defaults to 50. */
  readonly barHeight?: number;
  /**
   * Print the human-readable text under the bars. Defaults to `true`. EAN and UPC put the digits
   * between extended guard bars, with the leading (and UPC-A trailing) digit in the quiet zone.
   */
  readonly showText?: boolean;
  /** Frame the symbol and its quiet zones with bearer bars. Defaults to `true` for ITF-14 only. */
  readonly bearers?: boolean;
}

/** SVG-only options. */
export interface SvgOnlyOptions {
  /** Accessible name, written as `<title>` and `aria-label`. */
  readonly title?: string;
  /** Font of the human-readable text. Defaults to `monospace`. */
  readonly fontFamily?: string;
}

type Rect = readonly [x: number, y: number, w: number, h: number];

interface Geometry {
  /** Canvas size in modules. */
  readonly width: number;
  readonly height: number;
  /** Dark rectangles in canvas modules, all on integer coordinates. */
  readonly rects: readonly Rect[];
  /** Text with its left edge and top in canvas modules. */
  readonly text: readonly { readonly text: string; readonly left: number; readonly top: number }[];
}

// Text metrics in modules. The PNG font is 5x7 pixels on a 6-pixel advance with one pixel per
// module, and the SVG font size is picked to match: monospace advances 0.6em and digits are
// about 0.7em tall, so 10 gives a 6-module advance and 7-module digits.
const GLYPH_W = 5;
const GLYPH_H = 7;
const ADVANCE = 6;
const FONT_SIZE = 10;
const TEXT_GAP = 2;
const GUARD_DROP = 5;
const BEARER = 5;

const panic = (message: string): never => {
  throw new Panic(message, undefined);
};

const positive = (op: string, name: string, v: number) =>
  Number.isFinite(v) && v > 0 ? v : panic(`${op}: ${name} must be a positive number, got ${v}`);

// C0 controls and DEL are not valid XML and have no glyph.
const printable = (text: string) => text.replace(/[\u0000-\u001f\u007f]/g, " ");

const textWidth = (text: string) => [...text].length * ADVANCE - (ADVANCE - GLYPH_W);

function geometry(op: string, layout: Layout, options: BaseOptions & LinearOptions): Geometry {
  const matrix = layout.modules;
  const rows = matrix.length;
  const cols = matrix[0]?.length ?? 0;
  if (rows === 0 || cols === 0 || matrix.some(row => row.length !== cols)) {
    panic(`${op}: matrix must be a non-empty rectangle`);
  }
  const linear = rows === 1;
  const quiet = options.quietZone ?? (linear ? 11 : 4);
  if (!Number.isInteger(quiet) || quiet < 0) panic(`${op}: quietZone must be a non-negative integer, got ${quiet}`);
  const barHeight = linear ? positive(op, "barHeight", options.barHeight ?? 50) : 1;
  if (linear && !Number.isInteger(barHeight)) panic(`${op}: barHeight must be an integer, got ${barHeight}`);
  const spans = linear && (options.showText ?? true) ? (layout.text ?? []).filter(s => s.text.length > 0) : [];
  const bearers = linear && (options.bearers ?? layout.bearers ?? false);
  const drop = spans.length > 0 && layout.guards?.length ? GUARD_DROP : 0;
  const inGuard = (x: number) => drop > 0 && layout.guards!.some(([s, e]) => x >= s && x < e);

  // Symbol coordinates: the first module is at (0, 0).
  const rects: Rect[] = [];
  matrix.forEach((row, y) => {
    for (let x = 0; x < cols; x++) {
      if (!row[x]) continue;
      const tall = inGuard(x);
      const start = x;
      // One rectangle per horizontal run of equal-height dark modules keeps the output small.
      while (x + 1 < cols && row[x + 1] && inGuard(x + 1) === tall) x++;
      rects.push([start, y * barHeight, x - start + 1, barHeight + (tall ? drop : 0)]);
    }
  });

  let left = -quiet;
  let right = cols + quiet;
  let bottom = rows * barHeight + drop;
  if (bearers) {
    const outer = cols + 2 * quiet + 2 * BEARER;
    left -= BEARER;
    right += BEARER;
    rects.push(
      [left, -BEARER, outer, BEARER],
      [left, barHeight, outer, BEARER],
      [left, 0, BEARER, barHeight],
      [right - BEARER, 0, BEARER, barHeight],
    );
    bottom = barHeight + BEARER;
  }
  const textTop = (bearers ? barHeight + BEARER : barHeight) + TEXT_GAP;
  const text = spans.map(span => {
    const t = printable(span.text);
    const w = textWidth(t);
    const l = span.center - w / 2;
    left = Math.min(left, Math.floor(l));
    right = Math.max(right, Math.ceil(l + w));
    return { text: t, left: l, top: textTop };
  });
  if (text.length > 0) bottom = Math.max(bottom, textTop + GLYPH_H);
  // GS1 puts the quiet zone inside the bearer frame, so a framed symbol has no outer margin.
  const top = bearers ? -BEARER : -quiet;
  bottom += bearers ? (text.length > 0 ? TEXT_GAP : 0) : quiet;

  return {
    width: right - left,
    height: bottom - top,
    rects: rects.map(([x, y, w, h]) => [x - left, y - top, w, h]),
    text: text.map(t => ({ ...t, left: t.left - left, top: t.top - top })),
  };
}

const fmt = (n: number) => String(Math.round(n * 1000) / 1000);

export function toSvg(op: string, layout: Layout, options: BaseOptions & LinearOptions & SvgOnlyOptions = {}): string {
  const g = geometry(op, layout, options);
  const size = positive(op, "moduleSize", options.moduleSize ?? (layout.modules.length === 1 ? 2 : 4));
  const color = options.color ?? "#000";
  const svg = new Element("svg")
    .attr("viewBox", `0 0 ${g.width} ${g.height}`)
    .attr("width", fmt(g.width * size))
    .attr("height", fmt(g.height * size))
    .attr("shape-rendering", "crispEdges");
  if (options.title !== undefined) {
    svg.attr("role", "img").attr("aria-label", options.title).add(Element.leaf("title", options.title));
  }
  const background = options.background ?? "#fff";
  if (background !== "transparent") {
    svg.add(new Element("rect").attr("width", String(g.width)).attr("height", String(g.height)).attr("fill", background));
  }
  const d = g.rects.map(([x, y, w, h]) => `M${x} ${y}h${w}v${h}h${-w}z`).join("");
  svg.add(new Element("path").attr("d", d).attr("fill", color));
  for (const t of g.text) {
    svg.add(
      new Element("text")
        .attr("x", fmt(t.left + textWidth(t.text) / 2))
        .attr("y", fmt(t.top + GLYPH_H))
        .attr("text-anchor", "middle")
        .attr("font-family", options.fontFamily ?? "monospace")
        .attr("font-size", String(FONT_SIZE))
        .attr("fill", color)
        .addText(t.text),
    );
  }
  const out = svg.canonical();
  // Names are fixed above and values are escaped, so writing cannot fail.
  if (!out.ok) throw new Panic(`${op}: ${out.error.message}`, out.error);
  // Xml's canonical writer has no default-namespace support, but standalone SVG (files, data URLs,
  // <img src>) needs xmlns. Canonical output always starts with "<svg ", so insert it there.
  return `<svg xmlns="http://www.w3.org/2000/svg"${out.value.slice(4)}`;
}

const parseColor = (op: string, name: string, value: string): Rgba => {
  if (value === "transparent") return [0, 0, 0, 0];
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value)?.[1];
  if (hex === undefined) return panic(`${op}: PNG ${name} must be #rgb, #rgba, #rrggbb, #rrggbbaa or transparent, got ${value}`);
  const full = hex.length <= 4 ? [...hex].map(c => c + c).join("") : hex;
  const channel = (i: number) => Number.parseInt(full.slice(i * 2, i * 2 + 2), 16);
  return [channel(0), channel(1), channel(2), full.length === 8 ? channel(3) : 255];
};

/** 5x7 glyphs for ASCII 32 to 126. Each glyph is 7 rows, top first; each row is one base-32 digit whose 5 bits are the pixels, leftmost first. */
const FONT =
  "00000004444404aaa0000aavavaa4fke5u4op248j3cik8lid44800002488842842224804lel40044v4400000c48000v00000000cc01248g0ehjlphe4c4444eeh1248vv2421he26aiv22vgu11he68guhhev124888ehhehheehhf12c0cc0cc00cc0c48248g84200v0v008421248eh12404eh1dlleehhvhhhuhhuhhuehggghesihhhisvgguggvvggugggehgnhhfhhhvhhhe44444e72222ichikokihggggggvhrllhhhhhpljhhehhhhheuhhugggehhhliduhhukihfgge11uv444444hhhhhhehhhhha4hhhlllahha4ahhhhha444v1248gve88888e0g84210e22222e4ah0000000000v842000000e1fhfggmphhu00egghe11djhhf00ehvge698s8880fhhf1eggmphhh40c444e20622icggikokic44444e00qllhh00mphhh00ehhhe00uhugg00djf1100mpggg00ege1u88s889600hhhjd00hhha400hhlla00ha4ah00hhf1e00v248v244844244444448442448008l200";

/** Unknown characters (outside printable ASCII) draw as `?`. */
const glyph = (ch: string): string => {
  const code = ch.codePointAt(0)!;
  const i = code >= 32 && code <= 126 ? code - 32 : "?".charCodeAt(0) - 32;
  return FONT.slice(i * GLYPH_H, (i + 1) * GLYPH_H);
};

export function toPng(op: string, layout: Layout, options: BaseOptions & LinearOptions = {}) {
  const g = geometry(op, layout, options);
  const size = positive(op, "moduleSize", options.moduleSize ?? (layout.modules.length === 1 ? 2 : 4));
  if (!Number.isInteger(size)) panic(`${op}: PNG moduleSize must be an integer, got ${size}`);
  const background = parseColor(op, "background", options.background ?? "#fff");
  const color = parseColor(op, "color", options.color ?? "#000");
  const width = g.width * size;
  const height = g.height * size;
  const pixels = new Uint8Array(width * height);
  const fill = (x: number, y: number, w: number, h: number) => {
    for (let row = y; row < y + h; row++) pixels.fill(1, row * width + x, row * width + x + w);
  };
  for (const [x, y, w, h] of g.rects) fill(x * size, y * size, w * size, h * size);
  for (const t of g.text) {
    const top = t.top * size;
    [...t.text].forEach((ch, i) => {
      const left = Math.round((t.left + i * ADVANCE) * size);
      const rows = glyph(ch);
      for (let r = 0; r < GLYPH_H; r++) {
        const bits = Number.parseInt(rows[r]!, 32);
        for (let c = 0; c < GLYPH_W; c++) {
          if (bits & (1 << (GLYPH_W - 1 - c))) fill(left + c * size, top + r * size, size, size);
        }
      }
    });
  }
  // A transparent background keeps the dark color's RGB so scaled edges do not fringe.
  const palette: Rgba[] = [background[3] === 0 ? [color[0], color[1], color[2], 0] : background, color];
  return encodeIndexed({ width, height, palette, pixels }).mapError(error =>
    // The renderer builds the image itself, so a malformed one is a defect.
    error._tag === "Png.InvalidImage" ? panic(`${op}: ${error.message}`) : error);
}
