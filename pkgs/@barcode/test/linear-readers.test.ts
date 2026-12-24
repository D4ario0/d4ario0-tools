// The readers against our own symbols, photographed badly by test/support/distort.ts. Real photos of
// barcodes are not covered; the BoofCV QR photos serve as images without one.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import type { Result } from "@d4ario0/stdx";
import { Code128, code128Reader } from "@d4ario0/barcode/code-128";
import { Ean13, ean13Reader, type InvalidImage, type NotFound } from "@d4ario0/barcode/ean-13";
import { Ean8, ean8Reader } from "@d4ario0/barcode/ean-8";
import { Qr } from "@d4ario0/barcode/qr";
import { png } from "@d4ario0/barcode/renderer";
import { UpcA, upcAReader } from "@d4ario0/barcode/upc-a";
import { photograph, random, type Distortion } from "./support/distort.ts";
import { decodeJPEGLuma } from "./support/jpg.ts";
import { decodePNG, decodePNGLuma } from "./support/png.ts";

const readers = {
  ean_13: (await ean13Reader()).getOrThrow(),
  ean_8: (await ean8Reader()).getOrThrow(),
  upc_a: (await upcAReader()).getOrThrow(),
  code_128: (await code128Reader()).getOrThrow(),
};
const all = Object.values(readers);

const next = random(2024);
const pick = (n: number) => Math.floor(next() * n);
const digits = (n: number) => Array.from({ length: n }, () => pick(10)).join("");
const printable = (n: number) => Array.from({ length: n }, () => String.fromCharCode(32 + pick(95))).join("");
const samples = () => [
  Ean13.make(digits(12)), Ean8.make(digits(7)), UpcA.make(digits(11)), Code128.make(printable(3 + pick(10))), Code128.make(digits(8)),
].map(code => code.getOrThrow());

/** What a reader may say about a code of another format: UPC-A is EAN-13 with a leading zero. */
const allowed = (format: string, code: { format: string; text: string }): string | undefined =>
  format === code.format ? code.text
    : format === "ean_13" && code.format === "upc_a" ? `0${code.text}`
      : format === "upc_a" && code.format === "ean_13" && code.text.startsWith("0") ? code.text.slice(1) : undefined;

const cases: Record<string, Distortion> = {
  "2 px per module": { scale: 2 },
  "fractional scale": { scale: 2.7 },
  "large": { scale: 7 },
  "upside down": { scale: 3, angle: 180 },
  "tilted 5 degrees": { scale: 3, angle: 5 },
  "tilted 10 degrees, upside down": { scale: 3, angle: 190 },
  "blurred by a third of a module": { scale: 3, blur: 1 },
  "blurred by half a module": { scale: 4, blur: 2 },
  "noisy": { scale: 3, noise: 25 },
  "a shadow over one side": { scale: 3, shade: 0.3 },
  "faint": { scale: 3, dark: 100, light: 150, noise: 4 },
  "thick bars": { scale: 3, spread: 0.3 },
  "thin bars": { scale: 3, spread: -0.3 },
  "very short bars": { scale: 3, height: 4 },
  "a bit of everything": { scale: 3, blur: 0.8, angle: 4, noise: 8, shade: 0.5, dark: 40, light: 200, spread: 0.15 },
};

describe("linear readers", () => {
  it.each(Object.entries(cases))("read codes that are: %s", (_name, distortion) => {
    for (let seed = 1; seed <= 4; seed++) {
      for (const code of samples()) {
        const image = photograph(code.modules, { ...distortion, seed });
        for (const reader of all) {
          const wanted = allowed(reader.format, code);
          expect(reader.read(image).getOrNull(), `${reader.format} on ${code.format} ${code.text}`).toBe(wanted ?? null);
        }
      }
    }
  });

  it("read what the PNG renderer draws, from RGB too", async () => {
    for (const code of samples()) {
      const image = decodePNG((await code.render(png())).getOrThrow());
      expect(readers[code.format].read(image).getOrThrow()).toBe(code.text);
      const pixels = image.width * image.height, step = image.data.length / pixels;
      const rgb = new Uint8Array(3 * pixels).map((_, i) => image.data[Math.floor(i / 3) * step + (i % 3)]!);
      expect(readers[code.format].read({ width: image.width, height: image.height, data: rgb }).getOrThrow()).toBe(code.text);
    }
  });

  it("read every ASCII character in Code 128", () => {
    for (let from = 0; from < 128; from += 16) {
      const text = Array.from({ length: 16 }, (_, i) => String.fromCharCode(from + i)).join("");
      expect(readers.code_128.read(photograph(Code128.make(text).getOrThrow().modules, { scale: 2 })).getOrThrow()).toBe(text);
    }
  });

  it("never report a wrong text, however bad the image", () => {
    let read = 0;
    for (let seed = 1; seed <= 60; seed++) {
      for (const code of samples()) {
        const image = photograph(code.modules, {
          scale: 1 + 2 * next(), blur: 2 * next(), noise: 30 * next(), angle: 8 * next(), shade: 0.2 + 0.8 * next(), height: 12, seed,
        });
        for (const reader of all) {
          const found = reader.read(image);
          if (found.ok) expect(found.value).toBe(allowed(reader.format, code));
          read += Number(found.ok);
        }
      }
    }
    expect(read).toBeGreaterThan(50); // or the loop proves nothing
  });

  it("find nothing in symbols with random bars, noise, blank images and QR codes", () => {
    const image = (width: number, height: number, value: () => number) => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < width * height; i++) data.fill(value(), 4 * i, 4 * i + 4);
      return { width, height, data };
    };
    const images = [
      image(300, 200, () => 255), image(300, 200, () => 0), image(300, 200, () => pick(256)), image(1, 1, () => 0), image(4096, 1, () => pick(256)),
      photograph([Qr.make("https://example.com").getOrThrow().modules[10]!], { scale: 3 }),
    ];
    for (let seed = 1; seed <= 200; seed++) {
      const runs = Array.from({ length: [43, 59, 49, 55][seed % 4]! }, () => 1 + pick(4));
      images.push(photograph([runs.flatMap((n, i) => new Array<boolean>(n).fill(i % 2 === 0))], { scale: 2, height: 8, seed }));
    }
    for (const each of images) for (const reader of all) expect(reader.read(each).error?._tag).toBe("Barcode.NotFound");
  });

  it("do not accept a wrong check digit", () => {
    // Swap two neighboring digits, 3 and 9, of the right half: the bars stay valid.
    const row = Ean13.make("400638133393").getOrThrow().modules[0]!;
    const swapped = [...row.slice(0, 64), ...row.slice(71, 78), ...row.slice(64, 71), ...row.slice(78)];
    expect(swapped).not.toEqual(row);
    expect(readers.ean_13.read(photograph([swapped], { scale: 3 })).ok).toBe(false);
  });

  it("report malformed images and still read the next one", () => {
    const data = new Uint8ClampedArray(64 * 64 * 4);
    const bad = [
      { width: 64, height: 64, data: data.subarray(1) }, { width: 0, height: 64, data }, { width: -64, height: -64, data },
      { width: 64.5, height: 64, data }, { width: Number.NaN, height: 64, data }, { width: 5000, height: 1, data: new Uint8Array(20_000) },
      { width: 64, height: 64, data: [...data] as unknown as Uint8Array }, { width: 2 ** 32 + 64, height: 64, data },
    ];
    const good = Ean13.make("400638133393").getOrThrow();
    for (const image of bad) {
      expect(readers.ean_13.read(image).error?._tag).toBe("Barcode.InvalidImage");
      expect(readers.ean_13.read(photograph(good.modules, { scale: 2 })).getOrThrow()).toBe(good.text);
    }
    expectTypeOf(readers.ean_13.read).returns.toEqualTypeOf<Result<string, NotFound | InvalidImage>>();
  });

  it("read the largest image", () => {
    const data = new Uint8ClampedArray(4096 * 4096 * 4).fill(255);
    const code = Ean13.make("400638133393").getOrThrow();
    for (let y = 2000; y < 2200; y++) code.modules[0]!.forEach((dark, x) => {
      if (dark) data.fill(0, (y * 4096 + 500 + 8 * x) * 4, (y * 4096 + 508 + 8 * x) * 4);
    });
    expect(readers.ean_13.read({ width: 4096, height: 4096, data }).getOrThrow()).toBe(code.text);
  });
});

describe("scan", () => {
  it("returns the text, or undefined for a miss and a malformed image", () => {
    const code = Ean13.make("400638133393").getOrThrow();
    expect(readers.ean_13.scan(photograph(code.modules, { scale: 2 }))).toBe(code.text);
    expect(readers.ean_8.scan(photograph(code.modules, { scale: 2 }))).toBeUndefined();
    expect(readers.ean_13.scan({ width: 2, height: 2, data: new Uint8Array(3) })).toBeUndefined();
  });
});

describe("lazy readers", () => {
  it("are the readers of each format", async () => {
    const lazy = await import("@d4ario0/barcode/lazy");
    const code = Ean13.make("400638133393").getOrThrow();
    const reader = (await lazy.ean13Reader()).getOrThrow();
    expect(reader.read(photograph(code.modules, { scale: 2 })).getOrThrow()).toBe(code.text);
    for (const load of [lazy.qrReader, lazy.code128Reader, lazy.ean13Reader, lazy.ean8Reader, lazy.upcAReader]) {
      expect((await load()).getOrThrow().format).toBe(load.format);
    }
    expect((await lazy.ean13Reader({ module: {} as WebAssembly.Module })).error?._tag).toBe("Barcode.Unsupported");
  });
});

describe("loading a reader", () => {
  it("reports Unsupported where WebAssembly cannot be compiled", async () => {
    const broken = await ean13Reader({ module: {} as WebAssembly.Module });
    expect(broken.error).toMatchObject({ _tag: "Barcode.Unsupported", format: "ean_13" });
  });

  it("takes a precompiled module, for Cloudflare Workers", async () => {
    const file = readFileSync(new URL(import.meta.resolve("@d4ario0/barcode/ean-13.wasm")));
    const module = await WebAssembly.compile(file);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const reader = (await ean13Reader({ module })).getOrThrow();
    const code = Ean13.make("400638133393").getOrThrow();
    expect(reader.read(photograph(code.modules, { scale: 2 })).getOrThrow()).toBe(code.text);
  });
});

const photos = new URL("./vectors/boofcv-v3/detection/", import.meta.url);
describe.skipIf(!existsSync(photos))("photos without a linear barcode (pnpm vectors:qr)", () => {
  it("finds nothing in every eighth of the 536", () => {
    const files = readdirSync(photos, { recursive: true, encoding: "utf8" }).filter(f => /\.(jpe?g|png)$/i.test(f)).sort();
    for (const file of files.filter((_, i) => i % 8 === 0)) {
      const bytes = new Uint8Array(readFileSync(new URL(file, photos)));
      const { width, height, data } = file.endsWith(".png") ? decodePNGLuma(bytes) : decodeJPEGLuma(bytes);
      const rgb = new Uint8Array(3 * width * height);
      for (let i = 0; i < width * height; i++) rgb.fill(data[i]!, 3 * i, 3 * i + 3);
      for (const reader of all) expect(reader.read({ width, height, data: rgb }).ok, `${reader.format} on ${file}`).toBe(false);
    }
  }, 120_000);
});
