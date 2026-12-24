import { describe, expect, it } from "vite-plus/test";
import { X509 } from "@d4ario0/pki";
import * as OldNode from "@d4ario0/pki/Runtime/Node";
import * as OldX509 from "@d4ario0/pki/X509";
import * as node from "@d4ario0/pki/node";
import * as x509 from "@d4ario0/pki/x509";
import pkg from "../package.json" with { type: "json" };

describe("lowercase entries", () => {
  it("load the same modules as the PascalCase ones and the root", () => {
    expect(x509.parse).toBe(OldX509.parse);
    expect(x509.parse).toBe(X509.parse);
    expect(node.NodeKey).toBe(OldNode.NodeKey);
  });

  it("come first for every file, because editors suggest the first entry that matches", () => {
    const first = new Map<string, string>();
    for (const [key, target] of Object.entries(pkg.exports)) if (!first.has(target)) first.set(target, key);
    expect([...first.values()].filter(key => key !== key.toLowerCase())).toEqual([]);
    expect(Object.keys(pkg.exports).filter(key => key.includes("*"))).toEqual([]);
    expect(Object.keys(pkg.publishConfig.exports)).toEqual(Object.keys(pkg.exports));
  });
});
