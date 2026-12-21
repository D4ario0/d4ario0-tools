import { build } from "esbuild";
import { fileURLToPath } from "node:url";

/**
 * Bundle `worker.ts` (and the std and unstable sources it imports) into one ES module for miniflare.
 * `node:*` stays external: workerd provides those modules with `nodejs_compat`.
 */
export async function bundleWorker(entry = "./worker.ts"): Promise<string> {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    external: ["node:*"],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  return result.outputFiles[0]!.text;
}
