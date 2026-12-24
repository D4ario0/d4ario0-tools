import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // OpenSSL-backed interop tests spawn processes; give them room.
    testTimeout: 60_000,
  },
  // `pnpm build` (vp pack): one .js and one .d.ts per source module under dist/, mirroring src/,
  // so every subpath in publishConfig.exports maps onto a file. Development and tests resolve the
  // .ts sources through "exports"; only the published package points at dist/.
  pack: {
    entry: ["src/**/*.ts"],
    unbundle: true,
    dts: true,
    platform: "neutral",
    target: "es2024",
    tsconfig: "tsconfig.build.json",
    deps: { neverBundle: [/^node:/, /^cloudflare:/] },
    // Licenses of third-party code, next to that code. `pnpm check:packages` fails if one is missing.
    copy: ["hashes", "curves", "ciphers"].map(name => (
      { from: `../_internal/noble/${name}/LICENSE`, to: `dist/_internal/noble/${name}` })),
  },
});
