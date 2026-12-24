import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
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
    copy: [
      { from: "src/_internal/shims/result-typescript/LICENSE.md", to: "dist/_internal/shims/result-typescript" },
      { from: "../_internal/standard-schema/LICENSE", to: "dist/_internal/standard-schema" },
      ...["temporal-polyfill", "temporal-spec", "temporal-utils"].map(name => (
        { from: `../_internal/temporal-polyfill/${name}/LICENSE`, to: `dist/_internal/temporal-polyfill/${name}` })),
    ],
  },
});
