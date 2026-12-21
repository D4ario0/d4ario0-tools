#!/usr/bin/env node
// Fetches paulmillr/qr-code-vectors (Apache-2.0, ~210 MB) at a pinned commit into
// pkgs/@barcode/test/vectors (not committed). Tests that need it skip when it is absent.
// Usage: pnpm vectors:qr
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const COMMIT = "879c6b9d1f446d0cea3a4f908077d87902eea34d";
const out = resolve(import.meta.dirname, "../pkgs/@barcode/test/vectors");
const stamp = join(out, "COMMIT");
if (existsSync(stamp) && execFileSync("cat", [stamp]).toString().trim() === COMMIT) {
  console.log(`${out} is at ${COMMIT}`);
  process.exit(0);
}
const tmp = mkdtempSync(join(tmpdir(), "qr-vectors-"));
try {
  const tarball = join(tmp, "vectors.tar.gz");
  execFileSync("curl", ["-fsSL", "-o", tarball, `https://codeload.github.com/paulmillr/qr-code-vectors/tar.gz/${COMMIT}`], { stdio: "inherit" });
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // Extract in place (the archive's top directory is stripped); /tmp may be another filesystem.
  execFileSync("tar", ["-xzf", tarball, "-C", out, "--strip-components=1"]);
  writeFileSync(stamp, COMMIT + "\n");
  console.log(`${out}: qr-code-vectors at ${COMMIT}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
