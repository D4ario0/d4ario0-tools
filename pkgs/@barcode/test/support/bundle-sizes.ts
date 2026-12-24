// Bundles small entry files the way an app would. Run directly, prints the sizes for the README:
//   node test/support/bundle-sizes.ts
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

/**
 * What a browser downloads: first the entry with its static imports, then one chunk per file the
 * entry imports on demand. esbuild also writes chunks nothing refers to; those are left out.
 */
export async function split(contents: string): Promise<{ entry: string; chunks: string[] }> {
  const { outputFiles } = await build({
    stdin: { contents, resolveDir: fileURLToPath(new URL("..", import.meta.url)), loader: "ts" },
    bundle: true, minify: true, format: "esm", platform: "neutral", write: false, logLevel: "silent",
    splitting: true, outdir: "out",
  });
  const files = new Map(outputFiles.map(f => [f.path.slice(f.path.lastIndexOf("/") + 1), f.text]));
  const seen = new Set<string>();
  /** A file with everything it imports statically, minus what is already downloaded. */
  const download = (name: string): string => {
    if (seen.has(name)) return "";
    seen.add(name);
    const text = files.get(name)!;
    return [text, ...[...text.matchAll(/(?:from|import)"\.\/([^"]+)"/g)].map(m => download(m[1]!))].join("\n");
  };
  const entry = download("stdin.js");
  const chunks = [...entry.matchAll(/import\("\.\/([^"]+)"\)/g)].map(m => download(m[1]!));
  return { entry, chunks };
}

export async function bundle(contents: string): Promise<string> {
  const result = await build({
    stdin: { contents, resolveDir: fileURLToPath(new URL("..", import.meta.url)), loader: "ts" },
    bundle: true, minify: true, format: "esm", platform: "neutral", write: false, logLevel: "silent",
  });
  return result.outputFiles[0]!.text;
}

if (import.meta.main) {
  const kb = (n: number) => `${(n / 1000).toFixed(1)} KB`;
  const entries: [string, string][][] = [
    ...[["Qr", "qr"], ["Code128", "code-128"], ["Ean13", "ean-13"], ["Ean8", "ean-8"], ["UpcA", "upc-a"]].map(([n, p]) => [[n!, p!], ["svg", "renderer"]] as [string, string][]),
    [["Qr", "qr"], ["png", "renderer"]], [["Qr", "qr"], ["terminal", "renderer"]],
    [["code128Reader", "code-128"]], [["ean13Reader", "ean-13"]], [["ean8Reader", "ean-8"]], [["upcAReader", "upc-a"]],
    [["ean13Reader", "ean-13"], ["ean8Reader", "ean-8"], ["upcAReader", "upc-a"]], [["qrReader", "qr"]],
    [["Reader", "browser"]], [["Reader", "browser"], ["qrReader", "qr"]], [["Reader", "browser"], ["ean13Reader", "ean-13"]],
  ];
  for (const names of entries) {
    const code = await bundle(names.map(([name, path]) => `import { ${name} } from "@d4ario0/barcode/${path}"; console.log(${name});`).join("\n"));
    console.log(`| ${names.map(([name]) => `\`${name}\``).join(", ")} | ${kb(code.length)} | ${kb(gzipSync(code).length)} |`);
  }
  const { entry, chunks } = await split(`import { Reader } from "@d4ario0/barcode/browser"; import { qrReader, ean13Reader } from "@d4ario0/barcode/lazy"; console.log(Reader, qrReader, ean13Reader);`);
  console.log(`| \`Reader\`, lazy \`qrReader\` and \`ean13Reader\`: first download | ${kb(entry.length)} | ${kb(gzipSync(entry).length)} |`);
  console.log("on demand:", chunks.map(c => `${kb(c.length)} / ${kb(gzipSync(c).length)}`).join(", "));
}
