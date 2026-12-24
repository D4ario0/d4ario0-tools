// Read by ../../scripts/generate-reference.mjs.
import { readFileSync } from "node:fs";

const areas = {
  Qr: "formats", Code128: "formats", Ean13: "formats", Ean8: "formats", UpcA: "formats",
  Lazy: "lazy", Renderer: "rendering", Base45: "rendering",
};

// Import paths on the pages are the package's exports, looked up by the file they point at.
const { exports } = JSON.parse(readFileSync(new URL("../../pkgs/@barcode/package.json", import.meta.url), "utf8"));
const subpathOf = rel => {
  const key = Object.keys(exports).find(k => k !== "." && exports[k] === `./src/${rel}`);
  if (!key) throw new Error(`no export for src/${rel}: add one to pkgs/@barcode/package.json`);
  return `@d4ario0/barcode/${key.slice(2)}`;
};

export default {
  pkg: "@d4ario0/barcode",
  dir: "../../pkgs/@barcode",
  // The first entry is the package root barrel, which names the namespaces.
  entries: ["src/index.ts", "src/@Runtime/Browser/index.ts"],
  plainFolders: ["@Runtime"],
  flat: true,
  areaModes: { browser: "adapter" },
  areaTitles: { formats: "Formats", lazy: "Lazy readers", browser: "Camera", rendering: "Rendering and payloads" },
  areaOrder: ["formats", "lazy", "browser", "rendering"],
  // A format's subpath has named exports: the class, its errors and types, and the reader.
  importsOf({ base, area, importPath }) {
    const reader = `${base[0].toLowerCase()}${base.slice(1)}Reader`;
    if (area === "formats") return [`import { ${base}, ${reader} } from "${importPath}";`, "// or the class alone", `import { ${base} } from "@d4ario0/barcode";`];
    if (area === "lazy") return [`import { qrReader, code128Reader, ean13Reader, ean8Reader, upcAReader } from "${importPath}";`];
    return base === "Renderer" ? [`import { svg, png, terminal } from "${importPath}";`] : undefined;
  },
  classify({ rel, parts, base }) {
    if (base === "index") return null;
    if (parts[0] === "@Runtime") return { area: "browser", importPath: subpathOf(`@Runtime/${parts[1]}/index.ts`) };
    return { area: areas[base] ?? null, importPath: subpathOf(rel) };
  },
};
