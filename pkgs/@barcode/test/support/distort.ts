import type { Image } from "@d4ario0/barcode/ean-13";
import type { Matrix } from "@d4ario0/barcode/renderer";

export interface Distortion {
  /** Pixels per module; may be fractional. */
  readonly scale: number;
  /** Standard deviation of a Gaussian blur, in pixels. */
  readonly blur?: number;
  /** Clockwise rotation in degrees. */
  readonly angle?: number;
  /** Standard deviation of Gaussian noise, in gray levels. */
  readonly noise?: number;
  /** Light at the right edge as a fraction of the light at the left edge. */
  readonly shade?: number;
  /** Gray levels of the bars and the paper. */
  readonly dark?: number;
  readonly light?: number;
  /** Modules added to the width of every bar (ink spread). */
  readonly spread?: number;
  /** Bar height in modules, 40 by default. */
  readonly height?: number;
  readonly seed?: number;
}

/** A small seeded generator (mulberry32), so that a failure can be repeated. */
export const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};

const gaussian = (next: () => number) => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());

function blurred(src: Float32Array, width: number, height: number, sigma: number): Float32Array {
  const radius = Math.ceil(3 * sigma);
  const kernel = Array.from({ length: 2 * radius + 1 }, (_, i) => Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)));
  const total = kernel.reduce((a, b) => a + b);
  const pass = (from: Float32Array, dx: number, dy: number) => from.map((_, at) => {
    const x = at % width, y = Math.floor(at / width);
    let sum = 0;
    for (let k = -radius; k <= radius; k++) {
      const px = Math.min(width - 1, Math.max(0, x + k * dx)), py = Math.min(height - 1, Math.max(0, y + k * dy));
      sum += from[py * width + px]! * kernel[k + radius]!;
    }
    return sum / total;
  });
  return pass(pass(src, 1, 0), 0, 1);
}

/** Photograph a one-row symbol badly: draw it on gray paper, then tilt, shade, blur and add noise. */
export function photograph([row]: Matrix, options: Distortion): Image {
  const { scale, blur = 0, angle = 0, noise = 0, shade = 1, dark = 20, light = 235, spread = 0, height: bars = 40, seed = 1 } = options;
  const next = random(seed);
  const modules = row!.length;
  // Dark intervals in modules, widened by the ink spread.
  const intervals: [number, number][] = [];
  row!.forEach((on, x) => {
    if (!on) return;
    if (row![x - 1]) intervals.at(-1)![1]++;
    else intervals.push([x, x + 1]);
  });
  const ink = new Uint8Array((modules + 24) * 32);
  for (const [a, b] of intervals) ink.fill(1, Math.round((a + 12 - spread / 2) * 32), Math.round((b + 12 + spread / 2) * 32));
  const turn = (angle * Math.PI) / 180, cos = Math.cos(turn), sin = Math.sin(turn);
  const w = (modules + 24) * scale, h = (bars + 12) * scale;
  const width = Math.ceil(Math.abs(w * cos) + Math.abs(h * sin)), height = Math.ceil(Math.abs(w * sin) + Math.abs(h * cos));
  const [ox, oy] = [next(), next()]; // where the symbol falls on the pixel grid
  let pixels = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let s = 0; s < 16; s++) {
      const px = x + ox + ((s % 4) + 0.5) / 4 - width / 2 - 0.5, py = y + oy + (Math.floor(s / 4) + 0.5) / 4 - height / 2 - 0.5;
      const u = (px * cos + py * sin) / scale + (modules + 24) / 2, v = (-px * sin + py * cos) / scale;
      sum += Math.abs(v) < bars / 2 && ink[Math.floor(u * 32)] ? dark : light;
    }
    pixels[y * width + x] = (sum / 16) * (1 + (shade - 1) * (x / width));
  }
  if (blur > 0) pixels = blurred(pixels, width, height, blur) as typeof pixels;
  const data = new Uint8ClampedArray(width * height * 4);
  pixels.forEach((v, i) => {
    const value = v + (noise ? noise * gaussian(next) : 0);
    data.set([value, value, value, 255], i * 4);
  });
  return { width, height, data };
}
