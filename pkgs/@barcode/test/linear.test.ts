import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import type { Result } from "@d4ario0/stdx";
import { Code128, Ean13, Ean8, UpcA } from "@d4ario0/barcode";
import { Code128 as Code128Path, type InvalidInput } from "@d4ario0/barcode/code-128";
import { Ean13 as Ean13Path, type CheckDigitMismatch } from "@d4ario0/barcode/ean-13";
import { Ean8 as Ean8Path } from "@d4ario0/barcode/ean-8";
import { UpcA as UpcAPath } from "@d4ario0/barcode/upc-a";
import { png, svg, type Drawing, type Matrix } from "@d4ario0/barcode/renderer";
import { decodePNG } from "./support/png.ts";

/** Element widths of a one-row symbol, as a string of digits. */
const widths = ([row]: Matrix): string => {
  let out = "", run = 1;
  for (let i = 1; i <= row!.length; i++) {
    if (row![i] === row![i - 1]) run++;
    else { out += run; run = 1; }
  }
  return out;
};

// EAN and UPC widths were recorded from etiket's encoders, which ours replaced, after 60,000 random
// values matched. Code 128 widths are ours; `etiketModules` is the length etiket needed.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/linear-codes.json", import.meta.url), "utf8")) as
  Record<"ean_13" | "ean_8" | "upc_a", { value: string; text: string; widths: string }[]> &
  { code_128: { value: string; widths: string; etiketModules: number }[] };

describe("Ean13, Ean8 and UpcA", () => {
  it.each([["ean_13", Ean13], ["ean_8", Ean8], ["upc_a", UpcA]] as const)("%s matches the recorded symbols", (format, type) => {
    for (const { value, text, widths: expected } of fixtures[format]) {
      const code = type.make(value).getOrThrow();
      expect(code).toMatchObject({ format, text });
      expect(widths(code.modules)).toBe(expected);
      expect(type.make(text).getOrThrow().modules).toEqual(code.modules); // with the check digit
    }
  });

  it("are the same classes from the root and their subpaths", () => {
    expect([Ean13Path, Ean8Path, UpcAPath, Code128Path]).toEqual([Ean13, Ean8, UpcA, Code128]);
    expectTypeOf(Ean13.make("")).toEqualTypeOf<Result<Ean13, InvalidInput | CheckDigitMismatch>>();
  });

  it("report the guards, which reach into the text", () => {
    expect(Ean13.make("400638133393").getOrThrow().guards).toEqual([[0, 3], [45, 50], [92, 95]]);
    expect(Ean8.make("9638507").getOrThrow().guards).toEqual([[0, 3], [31, 36], [64, 67]]);
    expect(UpcA.make("03600029145").getOrThrow().guards).toEqual([[0, 10], [45, 50], [85, 95]]);
  });

  it("report a wrong check digit", () => {
    expect(Ean13.make("4006381333932").error).toMatchObject({ _tag: "Barcode.CheckDigitMismatch", format: "ean_13" });
    expect(Ean8.make("96385075").error).toMatchObject({ _tag: "Barcode.CheckDigitMismatch", format: "ean_8" });
    expect(UpcA.make("036000291453").error).toMatchObject({ _tag: "Barcode.CheckDigitMismatch", format: "upc_a" });
  });

  it("report letters and wrong lengths", () => {
    for (const value of ["", "12", "12ab", "40063813339a", "40063813339311", " 400638133393", "400638133393\n", "٤٠٠٦٣٨١٣٣٣٩٣"]) {
      for (const type of [Ean13, Ean8, UpcA]) expect(type.make(value).error?._tag).toBe("Barcode.InvalidInput");
    }
  });
});

describe("Code128", () => {
  it("matches the recorded symbols and is never longer than etiket's", () => {
    for (const { value, widths: expected, etiketModules } of fixtures.code_128) {
      const code = Code128.make(value).getOrThrow();
      expect(code).toMatchObject({ format: "code_128", text: value, guards: [] });
      expect(widths(code.modules)).toBe(expected);
      expect(code.modules[0]!.length).toBeLessThanOrEqual(etiketModules);
    }
  });

  it("picks the shortest mix of sets", () => {
    const modules = (value: string) => Code128.make(value).getOrThrow().modules[0]!.length;
    // Start, check digit and stop take 11 + 11 + 13; every other symbol takes 11.
    expect(["a", "123456", "12345", "a1234b"].map(modules)).toEqual([46, 68, 79, 101]);
    expect(modules("a\u0001b")).toBe(35 + 4 * 11); // one shift
    expect(modules("ab\u0001\u0002\u0003")).toBe(35 + 6 * 11); // one switch to set A
  });

  it("takes every ASCII character and nothing else", () => {
    const ascii = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i)).join("");
    expect(Code128.make(ascii).ok).toBe(true);
    for (const value of ["", "é", "a\u0080", "👋"]) {
      expect(Code128.make(value).error).toMatchObject({ _tag: "Barcode.InvalidInput", format: "code_128" });
    }
  });
});

describe("rendering linear codes", () => {
  it("hands plain data to a custom renderer", () => {
    const drawing = Ean8.make("9638507").getOrThrow().render({ render: (d: Drawing) => d });
    expect(drawing.finders).toEqual([]);
    expect(drawing.text).toEqual([{ text: "9638", center: 17 }, { text: "5074", center: 50 }]);
  });

  it("draws bars at barHeight without text", () => {
    const text = Ean8.make("9638507").getOrThrow().render(svg({ barHeight: 40, quietZone: 7, moduleSize: 1, showText: false })).getOrThrow();
    expect(text).toContain('viewBox="0 0 81 54"');
    expect(text).toMatch(/<path d="M7 7h1v40h-1z/);
    expect(text).not.toContain("<text");
  });

  it("extends EAN guards and splits the digits around them", () => {
    const text = Ean13.make("400638133393").getOrThrow().render(svg({ barHeight: 40, quietZone: 11, moduleSize: 1 })).getOrThrow();
    // 11 + 40 bars + 2 gap + 7 text + 11.
    expect(text).toContain('viewBox="0 0 117 71"');
    expect(text).toMatch(/<path d="M11 11h1v45h-1zM13 11h1v45h-1zM17 11h2v40h-2z/);
    const texts = [...text.matchAll(/<text[^>]* x="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].map(m => [m[1], m[2]]);
    expect(texts).toEqual([["5", "4"], ["35", "006381"], ["82", "333931"]]);
  });

  it("escapes text and drops control characters", () => {
    expect(Code128.make("a<b\tc").getOrThrow().render(svg()).getOrThrow()).toContain(">a&lt;b c</text>");
  });

  it("widens the canvas when the text is wider than the symbol", () => {
    const drawing: Drawing = { modules: [[true]], finders: [], guards: [], text: [{ text: "123456", center: 0.5 }] };
    const text = svg({ quietZone: 0, moduleSize: 1 }).render(drawing).getOrThrow();
    expect(Number(/viewBox="0 0 (\d+)/.exec(text)![1])).toBeGreaterThanOrEqual(6 * 6 - 1);
  });

  it("draws PNG with the same geometry as SVG", async () => {
    const out = decodePNG((await Ean13.make("400638133393").getOrThrow().render(png({ barHeight: 40, moduleSize: 2 }))).getOrThrow());
    expect([out.width, out.height]).toEqual([117 * 2, 71 * 2]);
    const dark = (x: number, y: number) => out.data[(y * out.width + x) * (out.data.length / (out.width * out.height))] === 0;
    // The start guard reaches into the text band, a data bar does not.
    expect(dark(11 * 2, 54 * 2)).toBe(true);
    expect(dark(17 * 2, 54 * 2)).toBe(false);
    // Some text pixels are drawn under the bars.
    expect(Array.from({ length: out.width }, (_, x) => dark(x, 57 * 2)).some(Boolean)).toBe(true);
  });
});
