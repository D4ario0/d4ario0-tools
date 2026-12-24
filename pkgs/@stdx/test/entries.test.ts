import { describe, expect, it } from "vite-plus/test";
import { Log, Logging, Result } from "@d4ario0/stdx";
import * as OldXml from "@d4ario0/stdx/Encoding/Xml";
import { err, fn, gen, ok } from "@d4ario0/stdx/result";
import { Element } from "@d4ario0/stdx/xml";
import pkg from "../package.json" with { type: "json" };

describe("lowercase entries", () => {
  it("load the same modules as the PascalCase ones", () => {
    expect(Element).toBe(OldXml.Element);
    expect(Logging.Logger).toBe(Log.Logger);
  });

  it("list the same subpaths for the workspace and for npm", () => {
    expect(Object.keys(pkg.publishConfig.exports).sort()).toEqual(Object.keys(pkg.exports).sort());
  });

  it("come first, because editors suggest the first entry that matches a file", () => {
    const first = new Map<string, string>();
    for (const [key, target] of Object.entries(pkg.exports)) {
      if (!first.has(target)) first.set(target, key);
    }
    expect([...first.values()].filter(key => key !== key.toLowerCase())).toEqual([]);
    expect(Object.keys(pkg.publishConfig.exports)).toEqual(Object.keys(pkg.exports));
  });

  it("have no wildcards, which make editors suggest paths that do not resolve", () => {
    expect(Object.keys(pkg.exports).filter(key => key.includes("*"))).toEqual([]);
  });

  it("export working standalone result functions", () => {
    const half = fn("half")(function* (n: number) {
      return n % 2 === 0 ? n / 2 : yield* err("odd");
    });
    expect(half(4).getOrThrow()).toBe(2);
    expect(half(3).error).toBe("odd");
    expect(gen(function* () { return (yield* ok(1)) + 1; }).getOrThrow()).toBe(2);
    expect(Result.isResult(ok())).toBe(true);
  });
});
