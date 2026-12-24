import type { Image } from "@d4ario0/barcode/qr";

interface Part { x: number; y: number; w: number; h: number; round: boolean }

const hex = (color: string) => {
  const full = color.length === 4 ? [...color.slice(1)].map(c => c + c).join("") : color.slice(1);
  return [0, 2, 4].map(i => Number.parseInt(full.slice(i, i + 2), 16));
};

const parsePart = (part: string): Part => {
  const rect = /^M([\d.]+) ([\d.]+)h([\d.]+)v([\d.]+)h-[\d.]+z$/.exec(part);
  if (rect) return { x: Number(rect[1]), y: Number(rect[2]), w: Number(rect[3]), h: Number(rect[4]), round: false };
  const round = /^M([\d.]+) ([\d.]+)a([\d.]+) [\d.]+ 0 1 0 [\d.]+ 0a[\d.]+ [\d.]+ 0 1 0 -[\d.]+ 0z$/.exec(part);
  if (!round) throw new Error(`unsupported path: ${part}`);
  const r = Number(round[3]);
  return { x: Number(round[1]), y: Number(round[2]) - r, w: 2 * r, h: 2 * r, round: true };
};

/**
 * Rasterize what `Renderer.svg` writes: paths of axis-aligned rectangles and circles, on a
 * background rectangle. Throws on any other path command.
 */
export function rasterizeSvg(svg: string, scale: number): Image {
  const [, w, h] = /viewBox="0 0 (\d+) (\d+)"/.exec(svg)!;
  const width = Number(w) * scale, height = Number(h) * scale;
  const attr = (tag: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1];
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const [tag] of svg.matchAll(/<path[^>]*>/g)) {
    const fill = hex(attr(tag, "fill")!);
    const evenodd = attr(tag, "fill-rule") === "evenodd";
    const hits = new Uint8Array(width * height);
    for (const { x, y, w: pw, h: ph, round } of attr(tag, "d")!.split(/(?=M)/).map(parsePart)) {
      for (let py = Math.floor(y * scale); py < (y + ph) * scale; py++) for (let px = Math.floor(x * scale); px < (x + pw) * scale; px++) {
        const cx = (px + 0.5) / scale - x - pw / 2, cy = (py + 0.5) / scale - y - ph / 2;
        if (!round || cx * cx + cy * cy <= (pw / 2) ** 2) hits[py * width + px]!++;
      }
    }
    hits.forEach((n, at) => { if (evenodd ? n % 2 === 1 : n > 0) data.set(fill, at * 4); });
  }
  return { width, height, data };
}
