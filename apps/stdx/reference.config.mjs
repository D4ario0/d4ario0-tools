// Read by ../../scripts/generate-reference.mjs.
import { readFileSync } from "node:fs";

const coreRoot = new Set(["Result", "Ref", "Schema", "Service", "Equals", "Hash", "Function", "Thunk"]);
// Unstable modules exported only from their own subpath, because they need an optional peer dependency.
const integrations = new Set(["@Unstable/Kysely.ts"]);
const collections = new Set(["Arr", "Map", "Set", "Obj", "Str", "Num", "BigInt", "Bytes", "Trie", "PriorityQueue", "Graph", "Random"]);

// Import paths on the pages are the lowercase subpaths, looked up by the file they point at.
const { exports } = JSON.parse(readFileSync(new URL("../../pkgs/@stdx/package.json", import.meta.url), "utf8"));
const subpathOf = rel => {
  const key = Object.keys(exports).find(k => k !== "." && k === k.toLowerCase() && exports[k] === `./src/${rel}`);
  if (!key) throw new Error(`no lowercase export for src/${rel}: add one to pkgs/@stdx/package.json`);
  return `@d4ario0/stdx/${key.slice(2)}`;
};

export default {
  pkg: "@d4ario0/stdx",
  dir: "../../pkgs/@stdx",
  folderPath: folder => subpathOf(`${folder}/index.ts`),
  // The first entry is the package root barrel, which names the namespaces.
  entries: ["src/index.ts", "src/@Runtime/Node/index.ts"],
  // Folders whose modules are not exported through a folder barrel namespace.
  plainFolders: ["@Runtime", "@Unstable"],
  areaModes: { browser: "adapter", node: "adapter", unstable: "flat" },
  notices: { unstable: { title: "Unstable", text: "Not covered by semver: any release may change or remove this module." } },
  areaTitles: {
    core: "Core", data: "Data classes", collections: "Collections and values", utilities: "Utilities", async: "Async", crypto: "Crypto",
    encoding: "Encoding", http: "HTTP", logging: "Logging", math: "Math", net: "Network", stream: "Streams",
    browser: "Browser adapters", node: "Node adapters", unstable: "Unstable",
  },
  areaOrder: ["core", "data", "collections", "utilities", "async", "crypto", "encoding", "http", "logging", "math", "net", "stream", "browser", "node", "unstable"],
  classify({ rel, parts, base }) {
    if (base === "index" || rel === "Temporal.ts") return null;
    if (parts[0] === "@Runtime") {
      if (parts[2] === "Crypto" && parts[3] === "internal.ts") return null;
      // The Node crypto adapter is one namespace, `NodeCrypto`, whose members are these files.
      const nodeCrypto = parts[1] === "Node" && (parts[2] === "Crypto" || rel === "@Runtime/Node/Crypto.ts");
      return {
        area: parts[1].toLowerCase(),
        importPath: subpathOf(`@Runtime/${parts[1]}/index.ts`),
        importName: nodeCrypto ? "NodeCrypto" : base,
        title: nodeCrypto ? (rel === "@Runtime/Node/Crypto.ts" ? "NodeCrypto" : `NodeCrypto.${base}`) : base,
      };
    }
    if (parts[0] === "@Unstable") {
      if (parts[1] === "@Runtime" || parts[1] === "_internal") return null;
      // Integrations with an optional peer dependency stay out of the barrel and keep their own path.
      if (integrations.has(rel)) return { area: "unstable", importPath: subpathOf(rel), importName: `Result${base}`, group: "Integrations" };
      // A module folder (`@Unstable/Storage/`, `@Unstable/Email/`) becomes a sidebar group.
      return { area: "unstable", importPath: subpathOf("@Unstable/index.ts"), ...(parts.length > 2 && { group: parts[1] }) };
    }
    if (parts.length > 1) return { area: parts[0].toLowerCase(), importPath: subpathOf(rel) };
    return { area: coreRoot.has(base) ? "core" : collections.has(base) ? "collections" : "utilities", importPath: subpathOf(rel) };
  },
};
