#!/usr/bin/env node
// Vendors the barcode encoders into pkgs/@barcode/src/_internal/shims. (QR is ported code in
// src/_internal/qr, not vendored.)
// Usage: pnpm vendor:barcodes <productdevbook/etiket git ref>
//   etiket: only the files reachable from the entries below. Relative imports are
//           extensionless upstream; they are rewritten to `.ts` for NodeNext resolution.
// Fails on any import it cannot resolve inside the repository.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const [etiketRef] = process.argv.slice(2);
if (!etiketRef) throw new Error("usage: node scripts/vendor-barcodes.mjs <etiket ref>");

const root = resolve(import.meta.dirname, "..");
const shims = join(root, "pkgs/@barcode/src/_internal/shims");
const tmp = mkdtempSync(join(tmpdir(), "vendor-barcodes-"));

function fetchRepo(repo, ref) {
  const dir = join(tmp, repo.replace("/", "-"));
  mkdirSync(dir);
  const url = `https://codeload.github.com/${repo}/tar.gz/${ref}`;
  execFileSync("sh", ["-c", `curl -fsSL "${url}" | tar -xz -C "${dir}" --strip-components=1`]);
  return dir;
}

const header = (repo, ref, license) =>
  `// Vendored from https://github.com/${repo} at ${ref} (${license}). Do not edit by hand;\n` +
  `// run \`pnpm vendor:barcodes\` instead.\n`;

// productdevbook/etiket
{
  const src = join(fetchRepo("productdevbook/etiket", etiketRef), "src");
  const out = join(shims, "etiket");
  rmSync(out, { recursive: true, force: true });
  const entries = [
    "encoders/code128.ts",
    "encoders/gs1-128.ts",
    "encoders/ean.ts",
    "encoders/upc.ts",
    "encoders/itf.ts",
    "encoders/code39.ts",
  ].map(f => join(src, f));
  const specifier = /(\bfrom\s*|\bimport\s*\(?\s*)(["'])([^"']+)\2/g;
  const seen = new Set();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const code = readFileSync(file, "utf8").replace(specifier, (match, lead, quote, spec) => {
      if (!spec.startsWith(".")) throw new Error(`unvendored import ${spec} in ${file}`);
      const base = resolve(dirname(file), spec);
      const next = [base, `${base}.ts`, join(base, "index.ts")].find(p => p.endsWith(".ts") && existsSync(p));
      if (!next) throw new Error(`cannot resolve ${spec} from ${file}`);
      queue.push(next);
      let rel = relative(dirname(file), next);
      if (!rel.startsWith(".")) rel = "./" + rel;
      return `${lead}${quote}${rel}${quote}`;
    });
    const target = join(out, relative(src, file));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, header("productdevbook/etiket", etiketRef, "MIT") + code);
  }
  cpSync(join(src, "../LICENSE"), join(out, "LICENSE"));
  writeFileSync(join(out, "VERSION"), `https://github.com/productdevbook/etiket/tree/${etiketRef}\n`);
}

rmSync(tmp, { recursive: true, force: true });
