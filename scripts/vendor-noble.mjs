#!/usr/bin/env node
// Vendors the noble cryptography files that @d4ario0/pki uses into
// pkgs/@pki/src/_internal/shims/noble/{hashes,curves,ciphers}.
// Usage: pnpm vendor:noble <hashes version> <curves version> <ciphers version>
// Fetches the npm tarballs and copies the TypeScript sources reachable from the entries below. Imports
// between the three packages (`@noble/hashes/utils.js`) are rewritten to relative paths. Fails on any
// import it cannot resolve inside the three packages, including `node:` imports.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const [hashes, curves, ciphers] = process.argv.slice(2);
if (!hashes || !curves || !ciphers) throw new Error("usage: node scripts/vendor-noble.mjs <hashes> <curves> <ciphers>");

const root = resolve(import.meta.dirname, "..");
const out = join(root, "pkgs/@pki/src/_internal/shims/noble");
const tmp = mkdtempSync(join(tmpdir(), "vendor-noble-"));

// Entries are the modules pki imports directly.
const entries = {
  hashes: ["hmac", "legacy", "pbkdf2", "sha2", "utils"],
  curves: ["ed25519", "nist"],
  ciphers: ["aes"],
};
const versions = { hashes, curves, ciphers };

const packages = {};
for (const name of Object.keys(entries)) {
  const dir = join(tmp, name);
  mkdirSync(dir);
  const url = `https://registry.npmjs.org/@noble/${name}/-/${name}-${versions[name]}.tgz`;
  execFileSync("sh", ["-c", `curl -fsSL "${url}" | tar -xz -C "${dir}" --strip-components=1`]);
  packages[name] = { dir, src: join(dir, "src"), version: versions[name] };
}

const owner = file => Object.entries(packages).find(([, p]) => file.startsWith(p.src + "/"))?.[0];
const specifier = /(\bfrom\s*|\bimport\s*\(?\s*)(["'])([^"']+)\2/g;
const seen = new Set();
const queue = Object.entries(entries).flatMap(([name, list]) => list.map(m => join(packages[name].src, `${m}.ts`)));
const files = new Map();

const resolveSpecifier = (spec, from) => {
  if (spec.startsWith(".")) return resolve(dirname(from), spec);
  const m = spec.match(/^@noble\/(hashes|curves|ciphers)\/(.+)\.js$/);
  if (m) return join(packages[m[1]].src, `${m[2]}.ts`);
  throw new Error(`unvendored import ${spec} in ${from}`);
};

while (queue.length) {
  const file = queue.pop();
  if (seen.has(file)) continue;
  seen.add(file);
  if (!existsSync(file)) throw new Error(`missing ${file}`);
  const code = readFileSync(file, "utf8").replace(specifier, (match, lead, quote, spec) => {
    const target = resolveSpecifier(spec, file);
    if (!owner(target)) throw new Error(`${spec} in ${file} leaves the vendored packages`);
    queue.push(target);
    let rel = relative(dirname(file), target);
    if (owner(target) !== owner(file)) rel = relative(dirname(shimPath(file)), shimPath(target));
    if (!rel.startsWith(".")) rel = "./" + rel;
    return `${lead}${quote}${rel}${quote}`;
  });
  files.set(file, code);
}

function shimPath(file) {
  const name = owner(file);
  return join(out, name, relative(packages[name].src, file));
}

rmSync(out, { recursive: true, force: true });
for (const [file, code] of files) {
  const target = shimPath(file);
  const name = owner(file);
  mkdirSync(dirname(target), { recursive: true });
  const header =
    `// @ts-nocheck: vendored; not written for noUncheckedIndexedAccess.\n` +
    `// Vendored from https://www.npmjs.com/package/@noble/${name}/v/${packages[name].version} (MIT). Do not edit by hand;\n` +
    `// run \`pnpm vendor:noble\` instead.\n`;
  writeFileSync(target, header + code);
}
for (const [name, p] of Object.entries(packages)) {
  cpSync(join(p.dir, "LICENSE"), join(out, name, "LICENSE"));
  writeFileSync(join(out, name, "VERSION"), `@noble/${name} ${p.version}\nhttps://github.com/paulmillr/noble-${name}\n`);
}
rmSync(tmp, { recursive: true, force: true });
console.log(`${files.size} files`);
