// Read by ../../scripts/generate-reference.mjs.
const areas = {
  Asn1: "encoding", Der: "encoding", Pem: "encoding",
  Key: "keys", Pkcs12: "keys",
  X509: "certificates", Csr: "certificates",
  Chain: "trust", Crl: "trust", Ocsp: "trust",
  Cms: "signatures", Tsp: "signatures",
};

export default {
  pkg: "@d4ario0/pki",
  dir: "../../pkgs/@pki",
  // The first entry is the package root barrel, which names the namespaces.
  entries: ["src/index.ts", "src/@Runtime/Node/index.ts"],
  plainFolders: ["@Runtime"],
  flat: true,
  areaModes: { node: "adapter" },
  notices: {},
  areaTitles: {
    encoding: "Encoding and containers", keys: "Keys and keystores", certificates: "Certificates",
    trust: "Trust and revocation", signatures: "Signatures and time-stamps", node: "Node runtime",
  },
  areaOrder: ["encoding", "keys", "certificates", "trust", "signatures", "node"],
  classify({ parts, base }) {
    if (base === "index" || base === "NodeProvider") return null;
    if (parts[0] === "@Runtime") {
      // The Node adapter modules are exported as NodeKey and NodePkcs12.
      const name = `Node${base}`;
      return { area: parts[1].toLowerCase(), importPath: `@d4ario0/pki/${parts[1].toLowerCase()}`, importName: name, title: name };
    }
    return { area: areas[base] ?? null, importPath: `@d4ario0/pki/${base.toLowerCase()}` };
  },
};
