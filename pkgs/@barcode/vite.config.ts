import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // The 9,281-code vector test takes about 4 s alone and more on a busy machine.
    testTimeout: 60_000,
  },
  // `pnpm build` (vp pack): one .js and one .d.ts per source module under dist/, mirroring src/,
  // so every subpath in publishConfig.exports maps onto a file. Development and tests resolve the
  // .ts sources through "exports"; only the published package points at dist/.
  pack: {
    entry: ["src/**/*.ts", "!src/**/*.d.ts"],
    unbundle: true,
    dts: true,
    platform: "neutral",
    target: "es2024",
    tsconfig: "tsconfig.build.json",
    deps: { neverBundle: [/^node:/, /^cloudflare:/] },
    // The .wasm exports with their type, and the license of the ported QR code.
    copy: [
      { from: "src/_internal/wasm/*/module.wasm", flatten: false },
      { from: "src/_internal/wasm/module.d.ts", flatten: false },
      { from: "src/_internal/qr/LICENSE", flatten: false },
    ],
  },
});
