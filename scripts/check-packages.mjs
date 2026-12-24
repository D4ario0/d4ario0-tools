// Checks the packages as npm users get them: packs each one (dist/ must be built), installs the
// tarballs into a scratch project outside the workspace, and imports every export under plain
// Node. Also checks that the licenses of included third-party code are packed. Wildcard exports ("./*") are expanded from the files in the tarball. WebAssembly exports are
// compiled instead of imported.
// Usage: node scripts/check-packages.mjs pkgs/@stdx pkgs/@pki pkgs/@barcode
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dirs = process.argv.slice(2).map(dir => resolve(dir));
if (dirs.length === 0) throw new Error("usage: node scripts/check-packages.mjs <package dir>...");

// License files of the third-party code a package may include, relative to `_internal/`.
const licenses = dir => [resolve("pkgs/_internal"), join(dir, "src/_internal")].flatMap(base =>
  existsSync(base) ? readdirSync(base, { recursive: true }).map(String).filter(file => /(^|\/)LICENSE[^/]*$/.test(file)) : []);

const scratch = mkdtempSync(join(tmpdir(), "check-packages-"));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ["ignore", "pipe", "inherit"] }).toString();
let failures = 0;
try {
  const tarballs = dirs.map(dir => {
    run("pnpm", ["pack", "--pack-destination", scratch], dir);
    const { name, version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    return join(scratch, `${name.replace("@", "").replace("/", "-")}-${version}.tgz`);
  });
  writeFileSync(join(scratch, "package.json"), JSON.stringify({ name: "check-packages", private: true, type: "module" }));
  run("pnpm", ["add", ...tarballs], scratch);

  for (const dir of dirs) {
    const { name } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const root = join(scratch, "node_modules", name);
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    for (const license of licenses(dir)) {
      // Only third-party code that this package ships needs its license here.
      const [top, ...rest] = license.split("/");
      if (!existsSync(join(root, "dist/_internal", top, top === "shims" ? rest[0] : "")) || existsSync(join(root, "dist/_internal", license))) continue;
      console.error(`${name}: dist/_internal/${license} is missing; add it to pack.copy in vite.config.ts`);
      failures++;
    }
    const specifiers = [];
    for (const [key, target] of Object.entries(manifest.exports ?? {})) {
      if (target === null) continue;
      if (typeof target !== "object" || !target.types || !target.default) {
        console.error(`${name}: export "${key}" must have "types" and "default", got ${JSON.stringify(target)}`);
        failures++;
        continue;
      }
      if (!key.includes("*")) {
        if (!existsSync(join(root, target.types))) {
          console.error(`${name}: export "${key}" types file ${target.types} is missing`);
          failures++;
        }
        if (target.default.endsWith(".wasm")) {
          const file = join(root, target.default);
          if (!existsSync(file) || !WebAssembly.validate(readFileSync(file))) {
            console.error(`${name}: export "${key}" is not a WebAssembly module: ${target.default}`);
            failures++;
          }
          continue;
        }
        specifiers.push(name + key.slice(1));
        continue;
      }
      // "./*" -> "./dist/*.js": every file directly in that folder is reachable through the pattern.
      const [prefix, suffix] = target.default.split("*");
      const folder = join(root, prefix);
      for (const file of readdirSync(folder)) {
        if (!file.endsWith(suffix) || file.endsWith(".d.ts")) continue;
        specifiers.push(name + key.replace("*", file.slice(0, -suffix.length)).slice(1));
      }
    }
    // Plain Node, in the scratch project: no TypeScript, no bundler, no workspace links.
    const probe = join(scratch, "probe.mjs");
    writeFileSync(probe, specifiers.map(s => `await import(${JSON.stringify(s)});`).join("\n"));
    try {
      run(process.execPath, [probe], scratch);
      console.log(`${name}: ${specifiers.length} exports import under Node ${process.version}`);
    } catch {
      console.error(`${name}: an export failed to import (see above)`);
      failures++;
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
if (failures) process.exit(1);
