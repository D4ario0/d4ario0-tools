#!/usr/bin/env node
// Generates content/docs/reference from the exported API of a package: one page per module with
// its description, example, and every export with signature, docs, parameters and members.
// Nothing under content/docs/reference is written by hand.
//
// Run it from an app folder (`pnpm run reference`). The app holds a `reference.config.mjs` that says
// which package to read and how its files map to areas (see apps/stdx and apps/pki). The app needs
// `ts6` (TypeScript 6 has a JS API, TypeScript 7 does not) and the package as dev dependencies.
//
// Examples from module headers are type-checked first (tsc). The ones that compile become `twoslash`
// blocks, so the site build checks them again; the others stay plain and are listed in the report.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const app = process.cwd();
const ts = (await import(pathToFileURL(createRequire(join(app, "package.json")).resolve("ts6")).href)).default;
const config0 = (await import(pathToFileURL(join(app, "reference.config.mjs")).href)).default;
const { pkg, areaTitles, areaOrder, classify, areaModes = {}, notices = {}, plainFolders = [], flat: flatOutput = false, folderPath = folder => `${pkg}/${folder}`, importsOf } = config0;
const pkgDir = resolve(app, config0.dir);
const src = join(pkgDir, "src");
const out = join(app, "content/docs/reference");
const scratch = join(app, ".cache/examples");
const demoted = new Set(JSON.parse(existsSync(join(app, ".cache/demoted.json")) ? readFileSync(join(app, ".cache/demoted.json"), "utf8") : "[]"));
// "adapter": the page imports `importName` from `importPath`. "flat": the same, and examples get no
// generated imports. Any other area is imported from the package root.
const isAdapter = area => areaModes[area] === "adapter" || areaModes[area] === "flat";

// ---------------------------------------------------------------- module list
const walk = dir =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? (e.name === "_internal" || e.name === "shims" ? [] : walk(join(dir, e.name))) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
  );

const modules = [];
for (const file of walk(src).sort()) {
  const rel = relative(src, file).replaceAll("\\", "/");
  const base = rel.split("/").at(-1).replace(/\.ts$/, "");
  const parts = rel.split("/");
  const c = classify({ rel, parts, base });
  if (!c) continue;
  const { area, importPath, importName = base, title = base, group } = c;
  modules.push({ file, rel, base, area, importPath, slug: title.replace(".", "-"), title, importName, group });
}

// ---------------------------------------------------------------- program
const config = ts.getParsedCommandLineOfConfigFile(join(pkgDir, config0.tsconfig ?? "tsconfig.json"), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: d => { throw new Error(String(d.messageText)); } });
const options = { ...config.options, types: ["node"], typeRoots: [join(app, "node_modules/@types"), join(app, "../../node_modules/@types")] };
const program = ts.createProgram([...modules.map(m => m.file), ...config0.entries.map(e => join(pkgDir, e))], options);
const checker = program.getTypeChecker();

const rootSymbol = checker.getSymbolAtLocation(program.getSourceFile(join(pkgDir, config0.entries[0])));
const rootExports = new Map(checker.getExportsOfModule(rootSymbol).map(s => [s.name, s]));
const resolveAlias = s => (s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s);
const namespaceOf = new Map(); // file -> root namespace name
for (const [name, s] of rootExports) {
  const target = resolveAlias(s);
  const decl = target.declarations?.[0];
  if (decl && ts.isSourceFile(decl)) namespaceOf.set(decl.fileName, name);
}

const folderNamespace = mod => {
  const parts = mod.rel.split("/");
  if (parts.length < 2 || plainFolders.includes(parts[0])) return undefined;
  if (namespaceOf.has(mod.file)) return undefined; // the module itself is a root namespace
  return namespaceOf.get(join(src, parts[0], "index.ts"));
};

// ---------------------------------------------------------------- text helpers
const escapeText = line => {
  // Escape MDX-significant characters outside inline code.
  return line
    .split(/(`[^`]*`)/)
    .map((part, i) => (i % 2 ? part : part.replace(/[<{}]/g, c => `\\${c}`).replace(/\\\\([<{}])/g, "\\$1")))
    .join("");
};
const links = text =>
  text.replace(/\{@link\s+([^}\s|]+)(?:[\s|]+([^}]*))?\}/g, (_m, target, label) => `\`${(label || target).trim()}\``).replace(/\{@(?:code|linkcode|linkplain)\s+([^}]*)\}/g, "`$1`");
const prose = text => {
  let fenced = false;
  return links(text)
    .split("\n")
    .map(line => {
      if (/^\s*```/.test(line)) {
        fenced = !fenced;
        return line;
      }
      return fenced ? line : escapeText(line);
    })
    .join("\n")
    .trim();
};
const oneLine = text => links(text).replace(/\s+/g, " ").trim();
const cell = text => oneLine(text).replace(/\|/g, "\\|").replace(/[<{}]/g, c => `\\${c}`);
const codeCell = text => "`" + text.replace(/\s+/g, " ").replace(/`/g, "'").replace(/\|/g, "\\|") + "`";
const firstSentence = text => {
  const flat = oneLine(text.replace(/```[\s\S]*?```/g, ""));
  const m = flat.match(/^(.+?[.!?])(\s|$)/);
  return (m ? m[1] : flat).slice(0, 220);
};

const fmt = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;
const typeText = (type, node) => checker.typeToString(type, node, fmt);
const sigText = (sig, node) => checker.signatureToString(sig, node, fmt | ts.TypeFormatFlags.WriteTypeArgumentsOfSignature, ts.SignatureKind.Call).replace(/^<|^\(/, m => m);

const partsText = parts => ts.displayPartsToString(parts ?? []);
const tagsOf = symbol => symbol.getJsDocTags(checker);
const tagText = tag => partsText(tag.text);
const docOf = symbol => partsText(symbol.getDocumentationComment(checker)).trim();

// ---------------------------------------------------------------- module doc comment
const moduleDoc = sf => {
  const m = sf.text.match(/\/\*\*[\s\S]*?@module[\s\S]*?\*\//);
  if (!m) return { description: "", examples: [] };
  const body = m[0].replace(/^\/\*\*|\*\/$/g, "").split("\n").map(l => l.replace(/^\s*\* ?/, ""));
  const description = [];
  const examples = [];
  let current;
  for (const line of body) {
    const tag = line.match(/^@(\w+)/);
    if (tag) {
      current = tag[1] === "example" ? { lines: [] } : undefined;
      if (current) examples.push(current);
      if (tag[1] === "example") continue;
      current = undefined;
      continue;
    }
    if (current) current.lines.push(line);
    else if (!examples.length) description.push(line);
  }
  const cleanDesc = description.join("\n").trim();
  return {
    description: cleanDesc,
    examples: examples.map(e => e.lines.join("\n").trim()).filter(Boolean),
  };
};

// ---------------------------------------------------------------- export documentation
const kindOf = (symbol, decl) => {
  if (!decl) return "other";
  if (ts.isClassDeclaration(decl)) return "class";
  if (ts.isInterfaceDeclaration(decl)) return "interface";
  if (ts.isTypeAliasDeclaration(decl)) return "type";
  if (ts.isEnumDeclaration(decl)) return "enum";
  if (ts.isModuleDeclaration(decl)) return "namespace";
  if (ts.isFunctionDeclaration(decl)) return "function";
  if (ts.isVariableDeclaration(decl) || ts.isPropertyAssignment(decl) || ts.isExportAssignment(decl)) {
    const type = checker.getTypeOfSymbolAtLocation(symbol, decl);
    return type.getCallSignatures().length ? "function" : "constant";
  }
  return "other";
};

const memberIsPublic = (member, moduleFile, allowShims = false) => {
  const decls = member.declarations ?? [];
  if (!decls.length) return false;
  if (member.name.startsWith("_") && member.name !== "_tag") return false;
  const d = decls[0];
  if (ts.getCombinedModifierFlags(d) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) return false;
  if (ts.isPrivateIdentifier(d.name ?? d)) return false;
  const file = d.getSourceFile().fileName;
  return file === moduleFile || (file.startsWith(src) && !file.includes("TaggedErrors") && (allowShims || !file.includes("shims")));
};

const memberRows = (type, node, moduleFile, statics = false, allowShims = false) => {
  const rows = [];
  for (const member of checker.getPropertiesOfType(type)) {
    if (!memberIsPublic(member, moduleFile, allowShims)) continue;
    const d = member.declarations[0];
    if (statics === false && ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Static) continue;
    const t = checker.getTypeOfSymbolAtLocation(member, node);
    const sigs = t.getCallSignatures();
    const shown = sigs.length && !(member.flags & ts.SymbolFlags.Property && !ts.isMethodDeclaration(d) && !ts.isMethodSignature(d) && !ts.isPropertySignature(d) && !ts.isPropertyDeclaration(d))
      ? sigs.map(s => sigText(s, node)).join("; ")
      : typeText(t, node);
    const optional = member.flags & ts.SymbolFlags.Optional ? "?" : "";
    const readonly = ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Readonly ? "readonly " : "";
    rows.push(`| ${codeCell(readonly + member.name + optional)} | ${codeCell(shown)} | ${cell(docOf(member))} |`);
  }
  return rows;
};

const tagsBlock = (symbol, signaturesDecl) => {
  const tags = tagsOf(symbol);
  const params = tags.filter(t => t.name === "param");
  const lines = [];
  if (params.length) {
    lines.push("", "| Parameter | Description |", "| --- | --- |");
    for (const p of params) {
      const parts = p.text ?? [];
      const name = parts[0]?.text ?? "";
      const rest = partsText(parts.slice(1)).replace(/^\s*-\s*/, "");
      lines.push(`| ${codeCell(name)} | ${cell(rest)} |`);
    }
  }
  const returns = tags.find(t => t.name === "returns" || t.name === "return");
  if (returns) lines.push("", `**Returns** ${prose(tagText(returns))}`);
  for (const t of tags.filter(t => t.name === "throws")) lines.push("", `**Throws** ${prose(tagText(t))}`);
  const dep = tags.find(t => t.name === "deprecated");
  if (dep) lines.push("", `<Callout type="warn" title="Deprecated">${prose(tagText(dep) || "Do not use in new code.")}</Callout>`);
  return lines;
};

const exampleFence = (code, id, valid) => {
  const body = code.replace(/^```\w*\n?/, "").replace(/\n?```$/, "");
  return "```ts" + (valid ? " twoslash" : "") + "\n" + body + "\n```";
};
const stripFence = code => code.replace(/^```\w*\n?/, "").replace(/\n?```\s*$/, "").trim();

// Examples collected for validation, keyed by id.
const examples = new Map(); // id -> { code, prelude, caption }
// A tag is either code, or a caption followed by one or more fenced blocks.
const splitExample = text => {
  const fence = /```\w*\n([\s\S]*?)```/g;
  const blocks = [...text.matchAll(fence)];
  if (!blocks.length) return { caption: "", code: text.trim() };
  return { caption: text.slice(0, blocks[0].index).trim(), code: blocks.map(b => b[1].trim()).join("\n\n") };
};
// A name used as a namespace (`Iter.map`), not a member (`x.Iter.map`) or a string. A spread
// (`...Iter.map`) still counts: only a dot after an identifier, `)` or `]` is member access.
const notMember = `(?<![\\w"'])(?<![\\w)\\]]\\.)`;
const usedNamespaces = code =>
  [...rootExports.keys()].filter(n => /^[A-Z]/.test(n) && new RegExp(`${notMember}${n}\\.[A-Za-z]`).test(code) && !/^\s*import\b[^\n]*\b${n}\b/m.test(code));
const addExample = (id, raw, mod) => {
  const { caption, code } = splitExample(raw);
  const body = code;
  let prelude = "";
  if (mod) {
    const names = new Set(usedNamespaces(body).filter(n => !["Map", "Set", "BigInt"].includes(n) || /\bMap\.[a-z]/.test(body) && mod.base === n));
    const lines = [];
    const ownNs = namespaceOf.get(mod.file);
    const folderNs = folderNamespace(mod);
    // A module name is imported only when the example uses it as a namespace (`Hex.encode`).
    const usesOwn = new RegExp(`${notMember}${mod.importName}\\.[a-zA-Z]`).test(body);
    if (areaModes[mod.area] === "flat") {
      // Flat modules export plain names: nothing to prepend.
    } else if (areaModes[mod.area] === "adapter") {
      if (usesOwn && !new RegExp(`import[^;]*\\b${mod.importName}\\b`).test(body)) lines.push(`import { ${mod.importName} } from "${mod.importPath}";`);
      names.delete(mod.importName);
    } else if (folderNs) {
      const usesBase = new RegExp(`${notMember}${mod.base}\\.[a-zA-Z]`).test(body);
      if (usesBase && !new RegExp(`import[^;]*\\b${mod.base}\\b`).test(body)) lines.push(`import { ${mod.base} } from "${folderPath(mod.rel.split("/")[0])}";`);
      names.delete(mod.base);
    } else if (ownNs && new RegExp(`${notMember}${ownNs}\\.[a-zA-Z]`).test(body)) names.add(ownNs);
    for (const n of [...names]) if (new RegExp(`import[^;]*\\b${n}\\b`).test(body)) names.delete(n);
    if (names.size) lines.push(`import { ${[...names].join(", ")} } from "${pkg}";`);
    prelude = lines.join("\n");
  }
  examples.set(id, { code: body, prelude, caption });
  return id;
};

const documentMembers = (mod, owner, type, node, ids, lines) => {
  const props = checker.getPropertiesOfType(type).filter(p => memberIsPublic(p, node.getSourceFile().fileName, true) && !(p.name.startsWith("_")));
  props.sort((a, b) => (a.declarations[0].pos - b.declarations[0].pos));
  for (const member of props) {
    const t = checker.getTypeOfSymbolAtLocation(member, node);
    const sigs = t.getCallSignatures();
    lines.push("", `#### \`${owner}.${member.name}\``, "");
    if (sigs.length) lines.push("```ts", ...sigs.map(sg => `${owner}.${member.name}${sigText(sg, node)}`), "```");
    else lines.push("```ts", `${owner}.${member.name}: ${typeText(t, node)}`, "```");
    const text = docOf(member);
    if (text) lines.push("", prose(text));
    lines.push(...tagsBlock(member, node));
    tagsOf(member).filter(tag => tag.name === "example").forEach((tag, i) => {
      const code = tagText(tag);
      const id = addExample(`${mod.slug}__${owner}.${member.name}__${i}`.replace(/[^\w.]/g, "_"), code, mod);
      ids.push(id);
      lines.push("", `@@EXAMPLE[${id}]@@`);
    });
  }
};

const documentExport = (mod, exp, ids) => {
  const symbol = resolveAlias(exp);
  const decl = symbol.declarations?.[0] ?? exp.declarations?.[0];
  if (!decl) return null;
  const kind = kindOf(symbol, decl);
  const name = exp.name;
  const text = docOf(symbol);
  const lines = [`### \`${name}\``, ""];
  const tags = tagsOf(symbol);
  if (tags.some(t => t.name === "internal")) return null;
  const exampleTags = tags.filter(t => t.name === "example");
  const type = checker.getTypeOfSymbolAtLocation(symbol, decl);
  const declFile = decl.getSourceFile().fileName;

  if (kind === "function") {
    const sigs = type.getCallSignatures();
    const shown = sigs.map(s => `function ${name}${sigText(s, decl)}`);
    lines.push("```ts", shown.join("\n"), "```");
  } else if (kind === "class") {
    const instance = checker.getDeclaredTypeOfSymbol(symbol);
    const base = (decl.heritageClauses ?? []).flatMap(h => h.types).map(t => t.getText()).join(", ");
    const heritage = base ? ` ${decl.heritageClauses[0].token === ts.SyntaxKind.ExtendsKeyword ? "extends" : "implements"} ${base}` : "";
    const ctors = checker.getTypeOfSymbolAtLocation(symbol, decl).getConstructSignatures();
    // Constructor parameters only: the instance type is the class itself.
    const ctorText = c =>
      `new (${c.getParameters().map(p => {
        const optional = p.valueDeclaration && ts.isParameter(p.valueDeclaration) && (p.valueDeclaration.questionToken || p.valueDeclaration.initializer) ? "?" : "";
        const rest = p.valueDeclaration && ts.isParameter(p.valueDeclaration) && p.valueDeclaration.dotDotDotToken;
        const text = typeText(checker.getTypeOfSymbolAtLocation(p, decl), decl);
        // A rest tuple such as `...args: [props: X]` reads better as its elements.
        if (rest && /^\[.*\]$/s.test(text)) return text.slice(1, -1);
        return `${rest ? "..." : ""}${p.name}${optional}: ${text}`;
      }).join(", ")})`;
    lines.push("```ts", `class ${name}${heritage}`, ...ctors.map(ctorText), "```");
    const inst = memberRows(instance, decl, declFile);
    // Tagged errors: the tag and message come from the TaggedError base, outside this module.
    const tagProp = instance.getProperty("_tag");
    if (tagProp) {
      const tagType = typeText(checker.getTypeOfSymbolAtLocation(tagProp, decl), decl);
      // Fields come from the payload type argument: TaggedError("Tag")<{ ... }>.
      const payloadNode = decl.heritageClauses?.[0]?.types?.[0]?.typeArguments?.[0];
      if (payloadNode) {
        const payload = checker.getTypeFromTypeNode(payloadNode);
        for (const prop of checker.getPropertiesOfType(payload)) {
          if (prop.name === "message" || inst.some(r => r.startsWith(`| \`${prop.name}\``) || r.startsWith(`| \`readonly ${prop.name}\``))) continue;
          const pd = prop.declarations?.[0];
          const readonly = pd && ts.getCombinedModifierFlags(pd) & ts.ModifierFlags.Readonly ? "readonly " : "";
          inst.push(`| ${codeCell(readonly + prop.name + (prop.flags & ts.SymbolFlags.Optional ? "?" : ""))} | ${codeCell(typeText(checker.getTypeOfSymbolAtLocation(prop, decl), decl))} | ${cell(docOf(prop))} |`);
        }
      }
      inst.unshift(`| \`message\` | \`string\` | A description of the failure. |`);
      inst.unshift(`| \`_tag\` | ${codeCell(tagType)} | The discriminant for \`match\`. |`);
    }
    if (inst.length) lines.push("", "| Member | Type | Description |", "| --- | --- | --- |", ...inst);
    const stat = memberRows(checker.getTypeOfSymbolAtLocation(symbol, decl), decl, declFile, true).filter(r => !r.startsWith("| `prototype`"));
    const statics = stat.filter(r => !inst.includes(r));
    if (statics.length) lines.push("", "**Static members**", "", "| Member | Type | Description |", "| --- | --- | --- |", ...statics);
  } else if (kind === "interface") {
    const t = checker.getDeclaredTypeOfSymbol(symbol);
    const tp = decl.typeParameters?.length ? `<${decl.typeParameters.map(p => p.getText()).join(", ")}>` : "";
    lines.push("```ts", `interface ${name}${tp}`, "```");
    const rows = memberRows(t, decl, declFile);
    if (rows.length) lines.push("", "| Member | Type | Description |", "| --- | --- | --- |", ...rows);
  } else if (kind === "type") {
    const full = decl.getText().replace(/^export\s+/, "");
    const clipped = full.split("\n").length > 40 ? full.split("\n").slice(0, 40).join("\n") + "\n  // ..." : full;
    lines.push("```ts", clipped, "```");
    const declared = checker.getDeclaredTypeOfSymbol(symbol);
    // An alias that only names a computed type (for example an `InstanceType<...>`) is unreadable;
    // show the union it resolves to.
    if (declared.isUnion() && !/\|/.test(full) && declared.types.length > 1) {
      lines.push("", "Resolves to:", "", "```ts", `type ${name} =\n  | ${declared.types.map(t => typeText(t, decl)).join("\n  | ")};`, "```");
    }
    if (!declared.isUnion?.() || true) {
      const rows = memberRows(declared.isUnion() ? declared.types[0] : declared, decl, declFile, false, true);
      if (rows.length && rows.length < 60) lines.push("", "| Member | Type | Description |", "| --- | --- | --- |", ...rows);
    }
  } else if (kind === "constant") {
    const objectLike = type.getProperties().length > 0 && !type.getCallSignatures().length;
    if (objectLike && type.getProperties().some(p => memberIsPublic(p, declFile, true))) {
      lines.push("```ts", `const ${name}: ${typeText(type, decl).slice(0, 200)}`, "```");
      documentMembers(mod, name, type, decl, ids, lines);
    } else lines.push("```ts", `const ${name}: ${typeText(type, decl)}`, "```");
  } else if (kind === "namespace" || kind === "enum") {
    const inner = checker.getExportsOfModule(symbol).filter(e => !e.name.startsWith("_"));
    const rows = inner.map(e => {
      const target = resolveAlias(e);
      const d = target.declarations?.[0];
      const t = d && ts.isTypeAliasDeclaration(d) ? "type" : d && ts.isInterfaceDeclaration(d) ? "interface" : "value";
      return `| ${codeCell(`${name}.${e.name}`)} | ${t} | ${cell(docOf(target))} |`;
    });
    if (rows.length) lines.push("Types in the `" + name + "` namespace:", "", "| Name | Kind | Description |", "| --- | --- | --- |", ...rows);
    if (symbol.flags & ts.SymbolFlags.Value) {
      lines.push("", `Values on \`${name}\`:`);
      documentMembers(mod, name, checker.getTypeOfSymbolAtLocation(symbol, decl), decl, ids, lines);
    }
  } else {
    lines.push("```ts", `export ${name}`, "```");
  }

  if (text) lines.push("", prose(text));
  lines.push(...tagsBlock(symbol, decl));
  exampleTags.forEach((t, i) => {
    const code = tagText(t);
    const id = addExample(`${mod.slug}__${name}__${i}`, code, mod);
    ids.push(id);
    lines.push("", `@@EXAMPLE[${id}]@@`);
  });
  return { kind, name, lines, pos: decl.pos, sourceFile: declFile };
};

// ---------------------------------------------------------------- pages
const pages = [];
for (const mod of modules) {
  const sf = program.getSourceFile(mod.file);
  if (!sf) continue;
  const moduleSymbol = checker.getSymbolAtLocation(sf);
  if (!moduleSymbol) continue;
  const { description, examples: moduleExamples } = moduleDoc(sf);
  const ids = [];
  const exportsOf = checker.getExportsOfModule(moduleSymbol).filter(s => !s.name.startsWith("_") && s.name !== "default");
  const docs = exportsOf.map(e => documentExport(mod, e, ids)).filter(Boolean);
  const byKind = k => docs.filter(d => k.includes(d.kind)).sort((a, b) => a.pos - b.pos);
  const sections = [
    ["Functions", byKind(["function"])],
    ["Classes", byKind(["class"])],
    ["Interfaces", byKind(["interface"])],
    ["Types", byKind(["type", "enum", "namespace"])],
    ["Constants", byKind(["constant", "other"])],
  ].filter(([, items]) => items.length);

  const ns = namespaceOf.get(mod.file);
  const folderNs = folderNamespace(mod);
  const flat = exportsOf.filter(e => rootExports.has(e.name));
  const importLines = [];
  if (folderNs) importLines.push(`import { ${folderNs} } from "${pkg}"; // used as ${folderNs}.${mod.base}`, `// or from the folder subpath\nimport { ${mod.base} } from "${folderPath(mod.rel.split("/")[0])}";`);
  else if (ns) importLines.push(`import { ${ns} } from "${pkg}";`);
  else if (flat.length && !isAdapter(mod.area))
    importLines.push(`import { ${flat.slice(0, 4).map(e => e.name).join(", ")} } from "${pkg}";`);
  if (isAdapter(mod.area)) {
    importLines.push(`import { ${mod.importName} } from "${mod.importPath}";`);
  } else if (folderNs) {
    // handled above
  } else if (exportsOf.length > flat.length && flat.some(e => e.name === mod.base && resolveAlias(e).flags & ts.SymbolFlags.Class)) {
    // The root exports the class; its functions, errors and types stay in the subpath.
    importLines.push(`// or the class with its functions, errors and types\nimport * as ${mod.base} from "${mod.importPath}";`);
  } else if (mod.rel.includes("/") || !ns) {
    importLines.push(ns ? `// or from the subpath\nimport * as ${ns} from "${mod.importPath}";` : `import { ${exportsOf.slice(0, 3).map(e => e.name).join(", ")} } from "${mod.importPath}";`);
  } else importLines.push(`// or from the subpath\nimport * as ${ns} from "${mod.importPath}";`);

  // An app can write the import block of a module itself.
  const ownImports = importsOf?.(mod);
  if (ownImports) importLines.splice(0, Infinity, ...ownImports);

  const moduleExampleIds = moduleExamples.map((code, i) => addExample(`${mod.slug}__module__${i}`, code, mod));
  ids.push(...moduleExampleIds);

  const lines = [];
  lines.push("---", `title: ${JSON.stringify(mod.title)}`, `description: ${JSON.stringify(firstSentence(description) || `The ${mod.title} module of ${pkg}.`)}`, "---", "");
  if (notices[mod.area]) lines.push(`<Callout type="warn" title=${JSON.stringify(notices[mod.area].title)}>`, `  ${notices[mod.area].text}`, "</Callout>", "");
  if (description) lines.push(prose(description), "");
  lines.push("## Import", "", "```ts", ...importLines, "```", "");
  moduleExampleIds.forEach(id => lines.push(`@@EXAMPLE[${id}]@@`, ""));
  if (sections.length) {
    lines.push("## API", "");
    for (const [title, items] of sections) {
      lines.push(`## ${title}`, "");
      for (const item of items) lines.push(...item.lines, "");
    }
    // The API heading above would duplicate: drop the generic one.
    lines.splice(lines.indexOf("## API"), 2);
  }
  pages.push({ mod, text: lines.join("\n") });
}

// ---------------------------------------------------------------- validate examples
rmSync(scratch, { recursive: true, force: true });
mkdirSync(scratch, { recursive: true });
const syntaxBad = new Set();
for (const [id, { code, prelude }] of examples) {
  const text = (prelude ? prelude + "\n" : "") + code + "\nexport {};\n";
  const parsed = ts.createSourceFile(`${id}.ts`, text, ts.ScriptTarget.ESNext, false, ts.ScriptKind.TS);
  // A syntax error anywhere stops tsc from reporting types, so such examples are kept out.
  if (parsed.parseDiagnostics.length) { syntaxBad.add(id); continue; }
  writeFileSync(join(scratch, `${id}.ts`), text);
}
writeFileSync(join(scratch, "tsconfig.json"), JSON.stringify({
  compilerOptions: { target: "ESNext", lib: ["ESNext", "DOM"], module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true, skipLibCheck: true, types: [], allowImportingTsExtensions: true },
  include: ["*.ts"],
}));
const bad = new Set();
try {
  execFileSync(join(app, "node_modules/.bin/tsc"), ["-p", scratch], { stdio: "pipe", cwd: app });
} catch (error) {
  for (const line of String(error.stdout).split("\n")) {
    const m = line.match(/^(.+?)\(\d+,\d+\): error/);
    if (m) bad.add(m[1].split("/").at(-1).replace(/\.ts$/, ""));
  }
}
const demotedPages = [...demoted].filter(d => d.startsWith("page:")).map(d => d.slice(5) + "__");
const invalid = new Set([...bad, ...syntaxBad, ...[...demoted].filter(d => !d.startsWith("page:")), ...[...examples.keys()].filter(id => demotedPages.some(p => id.startsWith(p)))]);

// ---------------------------------------------------------------- write
rmSync(out, { recursive: true, force: true });
const byArea = new Map();
for (const { mod, text } of pages) {
  const final = text.replace(/@@EXAMPLE\[([^\]]+)\]@@/g, (_m, id) => {
    const { code, prelude, caption } = examples.get(id);
    const isModule = id.includes("__module__");
    const shown = prelude ? `${prelude}\n// ---cut---\n${code}` : code;
    return (isModule ? "## Example\n\n" : "**Example**\n\n") + (caption ? prose(caption) + "\n\n" : "") + exampleFence(shown, id, !invalid.has(id));
  }).replace(/\n{3,}/g, "\n\n");
  const dir = flatOutput ? out : join(out, mod.area);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${mod.slug}.mdx`), final.trimEnd() + "\n");
  if (!byArea.has(mod.area)) byArea.set(mod.area, []);
  byArea.get(mod.area).push(mod);
}
// Sidebar entries for one area: ungrouped modules first, then each `group` from `classify` under a
// `---Group---` separator. Groups only label the sidebar; page paths stay flat.
const sidebar = mods => {
  const slugs = group => mods.filter(m => m.group === group).map(m => m.slug).sort();
  const groups = [...new Set(mods.map(m => m.group).filter(Boolean))].sort();
  return [...slugs(undefined), ...groups.flatMap(g => [`---${g}---`, ...slugs(g)])];
};
const order = areaOrder;
if (flatOutput) {
  // One folder, no area folders: the sidebar lists the modules in area order.
  const ordered = order.filter(a => byArea.has(a)).flatMap(a => byArea.get(a).map(m => m.slug).sort());
  writeFileSync(join(out, "meta.json"), JSON.stringify({ title: "API reference", pages: ordered }, null, 2) + "\n");
} else {
  for (const [area, mods] of byArea) {
    writeFileSync(join(out, area, "meta.json"), JSON.stringify({ title: areaTitles[area] + " reference", pages: sidebar(mods) }, null, 2) + "\n");
  }
  writeFileSync(join(out, "meta.json"), JSON.stringify({ title: "API reference", pages: order.filter(a => byArea.has(a)) }, null, 2) + "\n");
}
// A flat reference has no index page: it would show up in the sidebar as one more entry.
if (!flatOutput) writeFileSync(join(out, "index.mdx"), `---
title: API reference
description: Every module of ${pkg} with its exports, signatures and examples.
---

Generated from the source of \`${pkg}\`. Pick an area in the sidebar, or search.

${order.filter(a => byArea.has(a)).map(a => `- **${areaTitles[a]}**: ${byArea.get(a).sort().map(s => `\`${s}\``).join(", ")}`).join("\n")}
`);
writeFileSync(join(app, ".cache/reference-report.json"), JSON.stringify({ pages: pages.length, examples: examples.size, plain: [...invalid].filter(id => examples.has(id)).sort() }, null, 2));
console.log(`${pages.length} pages, ${examples.size} examples, ${[...invalid].filter(id => examples.has(id)).length} not type-checked (see .cache/reference-report.json)`);
