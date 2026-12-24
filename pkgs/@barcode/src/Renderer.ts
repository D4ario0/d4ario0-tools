/**
 * Turn a `Qr`, `Ean13` or any other code into SVG, PNG or terminal text. Pass a renderer to its `render` method.
 *
 * - {@link svg}: a string, for the web. The only one that can style dots and corners.
 * - {@link png}: bytes. Needs no canvas, so it also runs on the server. Asynchronous.
 * - {@link terminal}: block characters, for command-line output.
 *
 * Options that cannot be drawn are returned as {@link InvalidOptions}. For another output, write a
 * {@link Renderer}: it receives the modules as plain data and can return anything.
 *
 * @example
 * ```ts
 * import { Qr } from "@d4ario0/barcode";
 * import { png, svg, terminal } from "@d4ario0/barcode/renderer";
 *
 * const qr = Qr.make("https://example.com").getOrThrow();
 * qr.render(svg({ title: "Example link" })); // Result<string, InvalidOptions>
 * await qr.render(png({ moduleSize: 8 }));   // Result<Uint8Array, ...>
 * qr.render(terminal()).map(console.log);
 * ```
 * @module
 */
import { Panic } from "@d4ario0/stdx/tagged-errors";
import { encodeIndexed, type Rgba } from "@d4ario0/stdx/png";
import { Result } from "@d4ario0/stdx/result";
import { Element } from "@d4ario0/stdx/xml";
import {
  ADVANCE, checkSymbol, defaultModuleSize, FONT_SIZE, geometry, GLYPH_H, GLYPH_W, InvalidOptions, invalid, isLinear, positive, textWidth,
  type CornerName, type Drawing, type Finder, type LayoutOptions,
} from "./_internal/drawing.ts";

export { InvalidOptions };
export type { CornerName, Drawing, Finder, LayoutOptions, Matrix, Range, TextSpan } from "./_internal/drawing.ts";

/**
 * Draws a symbol. `Out` is whatever the renderer produces.
 *
 * @example
 * ```ts
 * import type { Renderer } from "@d4ario0/barcode/renderer";
 *
 * const ascii: Renderer<string> = {
 *   render: ({ modules }) => modules.map(row => row.map(dark => (dark ? "##" : "  ")).join("")).join("\n"),
 * };
 * ```
 * @category types
 */
export interface Renderer<Out> {
  render(drawing: Drawing): Out;
}

/**
 * How one corner of a QR code looks.
 * @category configuration
 */
export interface CornerStyle {
  /** Defaults to `"square"`. */
  readonly shape?: "square" | "round";
  /** Any CSS color. Defaults to the code's `color`. */
  readonly color?: string;
}

/**
 * Style of all three corners. A named corner overrides it for that corner.
 * @category configuration
 */
export interface Corners extends CornerStyle {
  readonly topLeft?: CornerStyle;
  readonly topRight?: CornerStyle;
  readonly bottomLeft?: CornerStyle;
}

/**
 * Options for {@link svg}.
 * @category configuration
 */
export interface SvgOptions extends LayoutOptions {
  /** Width of the whole image in px, quiet zone included. Use this or `moduleSize`. */
  readonly size?: number;
  /** Size of one module, in px. Defaults to 4 for QR codes and 2 for barcodes. */
  readonly moduleSize?: number;
  /** Any CSS color, so `currentColor` follows the surrounding text. Defaults to `#000`. */
  readonly color?: string;
  /** Any CSS color, or `transparent` for none. Defaults to `#fff`; scanners need contrast. */
  readonly background?: string;
  /** Accessible name, written as `<title>` and `aria-label`. */
  readonly title?: string;
  /** Font of the human-readable text. Defaults to `monospace`. */
  readonly fontFamily?: string;
  /** QR codes only: shape of the modules outside the corners. Defaults to `"square"`. */
  readonly dots?: "square" | "round";
  /** QR codes only: shape and color of the three corners. */
  readonly corners?: Corners;
}

/**
 * Options for {@link png}.
 * @category configuration
 */
export interface PngOptions extends LayoutOptions {
  /** Size of one module, in whole px. Defaults to 4 for QR codes and 2 for barcodes. */
  readonly moduleSize?: number;
  /** `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`. Defaults to `#000`. */
  readonly color?: string;
  /** Same formats as `color`, or `transparent`. Defaults to `#fff`. */
  readonly background?: string;
}

/**
 * Options for {@link terminal}.
 * @category configuration
 */
export interface TerminalOptions {
  /** Quiet zone around the symbol, in modules. Defaults to 4 for QR codes and 11 for barcodes. */
  readonly quietZone?: number;
  /** Barcodes only: bar height, in modules. A line holds two. Defaults to 16. */
  readonly barHeight?: number;
  /** Set for terminals with dark text on a light background. */
  readonly invert?: boolean;
}

const fmt = (n: number) => String(Math.round(n * 1000) / 1000);

const square = (x: number, y: number, side: number) => `M${x} ${y}h${side}v${side}h${-side}z`;
const circle = (x: number, y: number, side: number) => {
  const r = side / 2;
  return `M${x} ${y + r}a${r} ${r} 0 1 0 ${side} 0a${r} ${r} 0 1 0 ${-side} 0z`;
};
// A 7x7 ring, one module wide, around a 3x3 center. Drawn with the even-odd rule.
const finder = (x: number, y: number, shape: "square" | "round") => {
  const draw = shape === "round" ? circle : square;
  return draw(x, y, 7) + draw(x + 1, y + 1, 5) + draw(x + 2, y + 2, 3);
};

const isShape = (v: unknown) => v === undefined || v === "square" || v === "round";
const inFinder = (finders: readonly Finder[], x: number, y: number) =>
  finders.some(f => x >= f.x && x < f.x + 7 && y >= f.y && y < f.y + 7);

function checkShapes({ dots, corners }: SvgOptions): Result<void, InvalidOptions> {
  if (!isShape(dots)) return invalid("dots", `dots must be "square" or "round", got ${dots}`);
  for (const style of [corners, corners?.topLeft, corners?.topRight, corners?.bottomLeft]) {
    if (!isShape(style?.shape)) return invalid("corners", `corner shape must be "square" or "round", got ${style?.shape}`);
  }
  return Result.ok();
}

const drawSvg = /* @__PURE__ */ (/* @__PURE__ */ Result.fn("Renderer.svg"))(function* (drawing: Drawing, options: SvgOptions) {
  yield* checkShapes(options);
  const { corners, size } = options;
  const color = options.color ?? "#000";
  const roundDots = options.dots === "round" && !isLinear(drawing);
  // Unstyled corners stay in the main path, which merges runs of modules and is shorter.
  const finders = corners || roundDots ? drawing.finders : [];
  const g = yield* geometry(drawing, options, (x, y) => inFinder(finders, x, y));
  if (size !== undefined && options.moduleSize !== undefined) return yield* invalid("size", "Pass size or moduleSize, not both");
  const scale = size !== undefined
    ? (yield* positive("size", size)) / g.width
    : yield* positive("moduleSize", options.moduleSize ?? defaultModuleSize(drawing));

  const styles = finders.map(f => ({ f, shape: corners?.[f.corner]?.shape ?? corners?.shape ?? "square", color: corners?.[f.corner]?.color ?? corners?.color ?? color }));
  const out = new Element("svg")
    .attr("viewBox", `0 0 ${g.width} ${g.height}`)
    .attr("width", fmt(g.width * scale))
    .attr("height", fmt(g.height * scale));
  // Crisp edges keep squares sharp but make circles jagged.
  if (!roundDots && !styles.some(s => s.shape === "round")) out.attr("shape-rendering", "crispEdges");
  if (options.title !== undefined) {
    out.attr("role", "img").attr("aria-label", options.title).add(Element.leaf("title", options.title));
  }
  const background = options.background ?? "#fff";
  if (background !== "transparent") {
    out.add(new Element("rect").attr("width", String(g.width)).attr("height", String(g.height)).attr("fill", background));
  }
  const d = roundDots
    ? g.rects.flatMap(([x, y, w]) => Array.from({ length: w }, (_, i) => circle(x + i, y, 1)))
    : g.rects.map(([x, y, w, h]) => `M${x} ${y}h${w}v${h}h${-w}z`);
  out.add(new Element("path").attr("d", d.join("")).attr("fill", color));
  for (const { f, shape, color: fill } of styles) {
    out.add(new Element("path").attr("d", finder(f.x + g.origin[0], f.y + g.origin[1], shape)).attr("fill", fill).attr("fill-rule", "evenodd"));
  }
  for (const t of g.text) {
    out.add(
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
  // Names are fixed above, so a failure means a caller's string has characters XML cannot hold.
  const text = yield* out.canonical().mapError(error => new InvalidOptions({ option: "text", message: error.message }));
  // Xml's canonical writer has no default-namespace support, but standalone SVG (files, data URLs,
  // <img src>) needs xmlns. Canonical output always starts with "<svg ", so insert it there.
  return `<svg xmlns="http://www.w3.org/2000/svg"${text.slice(4)}`;
});

/**
 * Render as an SVG string. Text and colors are escaped, so the output is safe to insert as HTML.
 *
 * Round dots cover less area than squares and scan less reliably on small or worn prints. Use
 * `recovery: "Q"` or `"H"` with them.
 *
 * @example
 * ```ts
 * import { Qr } from "@d4ario0/barcode";
 * import { svg } from "@d4ario0/barcode/renderer";
 *
 * const styled = Qr.make("https://example.com", { recovery: "H" }).flatMap(qr => qr.render(svg({
 *   size: 200,
 *   dots: "round",
 *   corners: { shape: "round", topLeft: { shape: "round", color: "#c00" } },
 * })));
 * ```
 * @category renderers
 */
export const svg = (options: SvgOptions = {}): Renderer<Result<string, InvalidOptions>> =>
  ({ render: drawing => drawSvg(drawing, options) });

const parseColor = (option: string, value: string): Result<Rgba, InvalidOptions> => {
  if (value === "transparent") return Result.ok([0, 0, 0, 0]);
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value)?.[1];
  if (hex === undefined) return invalid(option, `PNG ${option} must be #rgb, #rgba, #rrggbb, #rrggbbaa or transparent, got ${value}`);
  const full = hex.length <= 4 ? [...hex].map(c => c + c).join("") : hex;
  const channel = (i: number) => Number.parseInt(full.slice(i * 2, i * 2 + 2), 16);
  return Result.ok([channel(0), channel(1), channel(2), full.length === 8 ? channel(3) : 255]);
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

/** Larger images would take over 256 MB of memory while drawing. */
const MAX_SIDE = 16_384;

const drawPng = /* @__PURE__ */ (/* @__PURE__ */ Result.fn("Renderer.png"))(async function* (drawing: Drawing, options: PngOptions) {
  const g = yield* geometry(drawing, options);
  const size = yield* positive("moduleSize", options.moduleSize ?? defaultModuleSize(drawing));
  if (!Number.isInteger(size)) return yield* invalid("moduleSize", `PNG moduleSize must be an integer, got ${size}`);
  const background = yield* parseColor("background", options.background ?? "#fff");
  const color = yield* parseColor("color", options.color ?? "#000");
  const width = g.width * size;
  const height = g.height * size;
  if (Math.max(width, height) > MAX_SIDE) return yield* invalid("moduleSize", `PNG would be ${width}x${height} px, the limit is ${MAX_SIDE} per side`);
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
  return yield* encodeIndexed({ width, height, palette, pixels }).mapError(error => {
    // The renderer builds the image itself, so a malformed one is a defect.
    if (error._tag === "Png.InvalidImage") throw new Panic(`Renderer.png: ${error.message}`, error);
    return error;
  });
});

/**
 * Render as PNG bytes at 1 bit per pixel. Pass them to `Url.dataUrl("image/png", bytes)` for an
 * `<img src>`, or write them to a file. Barcode text uses a built-in 5x7 pixel font covering
 * printable ASCII; other characters print as `?`.
 * @category renderers
 */
export const png = (options: PngOptions = {}): Renderer<ReturnType<typeof drawPng>> =>
  ({ render: drawing => drawPng(drawing, options) });

const drawTerminal = /* @__PURE__ */ (/* @__PURE__ */ Result.fn("Renderer.terminal"))(function* (drawing: Drawing, options: TerminalOptions) {
  const quiet = yield* checkSymbol(drawing, options.quietZone);
  const linear = isLinear(drawing);
  const bars = linear ? options.barHeight ?? 16 : 1;
  if (!Number.isInteger(bars) || bars < 1) return yield* invalid("barHeight", `barHeight must be a positive integer, got ${bars}`);
  const { modules } = drawing;
  const width = modules[0]!.length + 2 * quiet;
  const height = modules.length * bars + 2 * quiet;
  // By default the light modules are drawn, in the light text color of a dark terminal.
  const drawn = (x: number, y: number) =>
    y < height && (modules[Math.floor((y - quiet) / bars)]?.[x - quiet] ?? false) === (options.invert ?? false);
  const lines: string[] = [];
  // One character is half as wide as it is tall, so a line holds two rows of modules.
  for (let y = 0; y < height; y += 2) {
    let line = "";
    for (let x = 0; x < width; x++) line += drawn(x, y) ? (drawn(x, y + 1) ? "█" : "▀") : drawn(x, y + 1) ? "▄" : " ";
    lines.push(line);
  }
  return lines.join("\n");
});

/**
 * Render as block characters, two rows of modules per line, with no trailing line break. Made for
 * terminals with light text on a dark background; pass `invert` for the opposite. Barcode text is
 * not printed.
 * @category renderers
 */
export const terminal = (options: TerminalOptions = {}): Renderer<Result<string, InvalidOptions>> =>
  ({ render: drawing => drawTerminal(drawing, options) });
