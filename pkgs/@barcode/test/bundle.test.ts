// What an import costs: writers ship no WebAssembly, and a reader ships only its own module.
// `node test/support/bundle-sizes.ts` prints the table for the README.
import { describe, expect, it } from "vite-plus/test";
import { base64 as code128 } from "../src/_internal/wasm/code128-reader/module.ts";
import { base64 as ean } from "../src/_internal/wasm/ean-reader/module.ts";
import { base64 as qr } from "../src/_internal/wasm/qr-reader/module.ts";
import { bundle, split } from "./support/bundle-sizes.ts";

/** Base64 of "\0asm", which every module starts with. */
const MAGIC = "AGFzb";
const QR_READER = "windows-1256"; // from its table of character sets

const QR_WRITER = "encoding cannot hold"; // from an encoder message

const modules = (code: string) => code.split(MAGIC).length - 1;
const use = (name: string, path: string) => `import { ${name} } from "@d4ario0/barcode${path}"; console.log(${name});`;

describe("bundles", () => {
  it.each([
    ["Qr", "/qr"], ["Code128", "/code-128"], ["Ean13", "/ean-13"], ["Ean8", "/ean-8"], ["UpcA", "/upc-a"],
    ["Qr", ""], ["Code128", ""], ["Ean13", ""], ["Qr, Code128, Ean13, Ean8, UpcA, Renderer, Base45", ""],
    ["Scanner, Reader", "/browser"],
  ])("%s from %s has no reader", async (name, path) => {
    const code = await bundle(use(name, path));
    expect(modules(code)).toBe(0);
    expect(code).not.toContain(QR_READER);
  });

  it("the whole root has no reader", async () => {
    const code = await bundle(`import * as all from "@d4ario0/barcode"; console.log(all);`);
    expect(modules(code)).toBe(0);
    expect(code).not.toContain(QR_READER);
  });

  it.each([
    ["code128Reader", "/code-128", code128], ["ean13Reader", "/ean-13", ean], ["ean8Reader", "/ean-8", ean], ["upcAReader", "/upc-a", ean],
    ["qrReader", "/qr", qr],
  ])("%s has exactly its module", async (name, path, module) => {
    const code = await bundle(use(name, path));
    expect(modules(code)).toBe(1);
    expect(code).toContain(module);
    expect(code.includes(QR_READER)).toBe(module === qr);
    expect(code).not.toContain(QR_WRITER); // no encoder
  });

  it("the EAN and UPC readers share one module", async () => {
    const code = await bundle(["ean-13", "ean-8", "upc-a"].map((p, i) => use(["ean13Reader", "ean8Reader", "upcAReader"][i]!, `/${p}`)).join("\n"));
    expect(modules(code)).toBe(1);
  });

  it("lazy readers are separate downloads", async () => {
    const { entry, chunks } = await split(`${use("Reader", "/browser")} ${use("qrReader, ean13Reader", "/lazy")}`);
    expect(modules(entry)).toBe(0);
    expect(entry).not.toContain(QR_READER);
    expect(chunks.filter(code => code.includes(ean))).toHaveLength(1);
    expect(chunks.filter(code => code.includes(qr))).toHaveLength(1);
    expect(chunks).toHaveLength(2);
    expect(chunks.join()).not.toContain(QR_WRITER); // no encoder
  });

  it("the camera scanner has no QR encoder", async () => {
    expect(await bundle(use("Reader, Scanner", "/browser"))).not.toContain(QR_WRITER);
  });

  it("one format does not bring another", async () => {
    expect(await bundle(use("Ean13", ""))).not.toContain("212222222122"); // the Code 128 table
    expect(await bundle(use("Code128", ""))).not.toContain("ean_8");
  });
});
