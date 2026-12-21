import { assertOk, assertError, unwrapError } from "@d4ario0/stdx/Testing";
import { test, describe } from "vite-plus/test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Xml } from "@d4ario0/stdx";

const Element = Xml.Element;
const err = (input: string, options?: Xml.ParseOptions) => {
  const r = Xml.parse(input, options);
  return !r.ok ? r.error.message : undefined;
};

describe("Xml.parse", () => {
  test("elements, attributes, text, CDATA, comments, declaration", () => {
    const doc = Xml.parse(
      '﻿<?xml version="1.0"?>\n<!-- hi -->\n<a:root xmlns:a="urn:x" k=\'v &amp; w\'>' +
        "<b>  uno &lt;2&gt; &#233;&#xE9; </b><c/><b><![CDATA[<x>&amp;</x>]]> y</b></a:root>\n",
    ).getOrThrow();
    assert.equal(doc.name, "a:root");
    assert.equal(doc.local, "root");
    assert.equal(doc.prefix, "a");
    assert.equal(doc.uri, "urn:x");
    assert.equal(doc.getAttr("k"), "v & w");
    assert.equal(doc.get("b")!.value(), "uno <2> éé");
    assert.equal(doc.getAll("b")[1]!.text(), "<x>&amp;</x> y");
    assert.equal(doc.getValue("c"), undefined);
  });

  test("find is depth first and skips self", () => {
    const doc = Xml.parse("<r><a><b><t>1</t></b></a><t>2</t></r>").getOrThrow();
    assert.equal(doc.find("t")!.value(), "1");
    assert.equal(doc.find("r"), undefined);
  });

  test("adjacent text and CDATA merge into one text node", () => {
    const doc = Xml.parse("<a>x<![CDATA[y]]>z</a>").getOrThrow();
    assert.deepEqual(doc.children, ["xyz"]);
  });

  test("rejects malformed input with a reason", () => {
    for (const [input, why] of [
      ["", "expected the root element"],
      ["<a>", "<a> is not closed"],
      ["<a></b>", "<a> closed by </b>"],
      ["<a>x &nbsp; y</a>", "unknown entity &nbsp;"],
      ["<a>&#0;</a>", "unknown entity &#0;"],
      ["<a>&#1;</a>", "unknown entity &#1;"],
      ["<a>& b</a>", "unterminated entity"],
      ["<a k=v/>", "unquoted attribute in <a>"],
      ["<a k/>", "attribute without a value in <a>"],
      ['<a k="1" k="2"/>', "duplicate attribute k in <a>"],
      ['<a k="1"j="2"/>', "expected whitespace in <a>"],
      ['<a k="<"/>', "'<' in an attribute of <a>"],
      ["<a/><b/>", "content after the root element"],
      ["<a/>text", "content after the root element"],
      ["<a><![CDATA[x</a>", "unterminated CDATA section"],
      ["<a>]]></a>", "']]>' is not allowed in text"],
      ["<a><!-- a -- b --></a>", "'--' is not allowed in a comment"],
      ["<a><!-- a ---></a>", "'--' is not allowed in a comment"],
      ["<a><?xml version='1.0'?></a>", "misplaced XML declaration"],
      ["<?xml ?><a/>", "malformed XML declaration"],
      ["<?xml?><a/>", "misplaced XML declaration"],
      ["<?1x?><a/>", 'invalid processing instruction target "1x"'],
      ["<1a/>", 'invalid name "1a"'],
      ["<a:b:c/>", 'invalid name "a:b:c"'],
      ["<!DOCTYPE a><a/>", "DTDs are not accepted"],
      ['<!DOCTYPE a [<!ENTITY e "boom">]><a>&e;</a>', "DTDs are not accepted"],
      ['<!DOCTYPE a [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><a>&xxe;</a>', "DTDs are not accepted"],
      ["<a>\u0001</a>", "character U+0001 is not allowed in XML"],
      ["<a>\uD800</a>", "character U+D800 is not allowed in XML"],
    ] as const)
      assert.equal(err(input), why, input);
  });

  test("an end tag before any root element is a missing root, not a crash message", () => {
    assert.equal(err("</a>"), "expected the root element");
    assert.equal(err("<!-- c --></a><a/>"), "expected the root element");
    assert.equal(err("<a/></a>"), "content after the root element");
  });

  test("entity references: no & inside, short names only; the earliest error wins", () => {
    assert.equal(err("<a>&#233&amp;</a>"), "unterminated entity");
    assert.equal(err(`<a>&${"x".repeat(40)};</a>`), "unterminated entity");
    assert.equal(err("<a>&amxml; ]]></a>"), "unknown entity &amxml;");
    assert.equal(err("<a>]]> &amxml;</a>"), "']]>' is not allowed in text");
    assert.equal(Xml.parse("<a>&#x10FFFF;</a>").getOrThrow().value(), "\u{10FFFF}");
  });

  test("errors in text point at the offending character", () => {
    const r = Xml.parse("<a>\n  ok &nope; </a>");
    assertError(r);
    assert.deepEqual([r.error.line, r.error.column], [2, 6]);
    const t = Xml.parse("<a>ab]]>c</a>");
    assertError(t);
    assert.deepEqual([t.error.line, t.error.column], [1, 6]);
  });

  test("character references must be XML Chars", () => {
    assert.equal(err("<a>&#xD800;</a>"), "unknown entity &#xD800;");
    assert.equal(err("<a>&#x110000;</a>"), "unknown entity &#x110000;");
    assert.equal(Xml.parse("<a>&#x1F600;</a>").getOrThrow().value(), "😀");
  });

  test("entity names do not resolve through Object.prototype", () => {
    for (const name of ["toString", "constructor", "__proto__", "hasOwnProperty"])
      assert.equal(err(`<a>&${name};</a>`), `unknown entity &${name};`);
  });

  test("limits are options", () => {
    assert.equal(err("<a>".repeat(40) + "</a>".repeat(40), { maxDepth: 32 }), "nested too deeply");
    assertOk(Xml.parse("<a>".repeat(200) + "</a>".repeat(200)));
    assert.equal(err(`<a>${"x".repeat(100)}</a>`, { maxInput: 50 }), "input too large");
  });

  test("deep nesting does not overflow the stack", () => {
    const n = 100_000;
    const r = Xml.parse("<a>".repeat(n) + "</a>".repeat(n), { maxDepth: n });
    assertOk(r);
  });

  test("line endings and attribute whitespace are normalized", () => {
    const doc = Xml.parse('<a v="x\ty\nz\r\nw&#9;&#10;">l1\r\nl2\rl3</a>').getOrThrow();
    assert.equal(doc.getAttr("v"), "x y z w\t\n");
    assert.equal(doc.text(), "l1\nl2\nl3");
  });

  test("processing instructions with and without data", () => {
    assertOk(Xml.parse("<?pi?><a><?pi data?></a><?pi2 x ?>"));
  });

  test("errors carry line and column", () => {
    const r = Xml.parse("<a>\n  <b>\n  </c>\n</a>");
    assertError(r);
    assert.equal(r.error.line, 3);
    assert.equal(r.error.column, 3);
  });

  test("namespaces: default, scoping, redeclaration, attributes", () => {
    const doc = Xml.parse(
      '<r xmlns="urn:d" xmlns:p="urn:p"><a/><p:b xmlns:p="urn:q"><p:c/></p:b><x xmlns=""><y/></x></r>',
    ).getOrThrow();
    assert.equal(doc.uri, "urn:d");
    assert.equal(doc.get("a")!.uri, "urn:d");
    assert.equal(doc.get("b")!.uri, "urn:q");
    assert.equal(doc.get("b")!.get("c")!.uri, "urn:q");
    assert.equal(doc.get("x")!.uri, undefined);
    assert.equal(doc.get("x")!.get("y")!.uri, undefined);
    assert.equal(Xml.parse('<a xml:lang="es"/>').getOrThrow().getAttr("xml:lang"), "es");
  });

  test("namespace errors", () => {
    assert.equal(err("<p:a/>"), "undeclared namespace prefix p in <p:a>");
    assert.equal(err('<a p:x="1"/>'), "undeclared namespace prefix p in attribute p:x");
    assert.equal(err('<a xmlns:p=""/>'), "namespace prefix p cannot be undeclared");
    assert.equal(err('<a xmlns:xmlns="u"/>'), "the xmlns prefix cannot be declared");
  });
});

describe("Xml.events", () => {
  test("yields tokens lazily and ends on the first error", () => {
    const toks = [...Xml.events("<a x='1'><b/>hi</a>")].map((r) => r.getOrThrow());
    assert.deepEqual(
      toks.map((t) => t.type + ("name" in t ? ":" + t.name : "")),
      ["start:a", "start:b", "end:b", "text", "end:a"],
    );
    const bad = [...Xml.events("<a><b></a>")];
    assertOk(bad[0]!);
    assertOk(bad[1]!);
    assertError(bad[bad.length - 1]!);
    assert.equal(bad.filter(r => !r.ok).length, 1);
  });

  test("an early break never reaches later errors", () => {
    let n = 0;
    for (const r of Xml.events("<a><b/></a><!-- ok --><garbage")) {
      r.getOrThrow();
      if (++n === 2) break;
    }
    assert.equal(n, 2);
  });
});

describe("canonical form", () => {
  const canon = (e: Xml.Element) => e.canonical().getOrThrow();

  test("empty elements are tag pairs, attributes sorted", () => {
    assert.equal(canon(new Element("a").attr("z", "1").attr("b", "2")), '<a b="2" z="1"></a>');
  });

  test("namespace declarations first, sorted by prefix", () => {
    const e = new Element("a").attr("x", "1").attr("xmlns:z", "urn:z").attr("xmlns:b", "urn:b");
    assert.equal(canon(e), '<a xmlns:b="urn:b" xmlns:z="urn:z" x="1"></a>');
  });

  test("escaping (> only in text)", () => {
    const e = new Element("a").attr("v", "<&>\"\t\n\r'").addText("<&>\"\t\n\r'");
    assert.equal(canon(e), '<a v="&lt;&amp;>&quot;&#x9;&#xA;&#xD;\'">&lt;&amp;&gt;"\t\n&#xD;\'</a>');
  });

  test("namespace already rendered on an ancestor is not repeated; redeclaration is", () => {
    assert.equal(
      canon(new Element("a").attr("xmlns:p", "urn:p").add(new Element("p:b"))),
      '<a xmlns:p="urn:p"><p:b></p:b></a>',
    );
    assert.equal(
      canon(new Element("a").attr("xmlns:p", "1").add(new Element("b").attr("xmlns:p", "2"))),
      '<a xmlns:p="1"><b xmlns:p="2"></b></a>',
    );
  });

  test("canonicalIn renders ancestor namespaces on the apex", () => {
    const sub = new Element("p:b");
    assert.equal(
      sub.canonicalIn([["q", "urn:q"], ["p", "urn:p"]]).getOrThrow(),
      '<p:b xmlns:p="urn:p" xmlns:q="urn:q"></p:b>',
    );
  });

  test("refuses unsupported attributes and illegal characters", () => {
    assertError(new Element("a").attr("xmlns", "u").canonical());
    assertError(new Element("a").attr("p:x", "1").canonical());
    for (const c of ["\0", "\u0008", "\u001F", "￾", "\uD800"]) {
      assertError(Element.leaf("a", `x${c}`).canonical());
      assertError(new Element("a").attr("v", `x${c}`).canonical());
    }
    assert.equal(canon(Element.leaf("a", "😀 Ñandú")), "<a>😀 Ñandú</a>");
  });

  test("name validation", () => {
    for (const name of ["a", "_x", "ds:Signature", "a-b.c_1", "razónSocial", "名前", "x·y"])
      assert.equal(canon(new Element(name)), `<${name}></${name}>`);
    for (const name of ["", "1a", "-a", "a:", ":a", "a:b:c", "a\tb", "a b", "a><script>x</script><b"]) {
      const r = new Element(name).canonical();
      assert.match(unwrapError(r).message, /^invalid element name /, JSON.stringify(name));
    }
    const long = new Element(`${"a".repeat(100)} b`).canonical();
    assert.equal(unwrapError(long).message, `invalid element name "${"a".repeat(40)}…"`);
    const p = new Element("a").canonicalIn([["p q", "u"]]);
    assert.equal(unwrapError(p).message, 'invalid namespace prefix "p q"');
  });

  test("clone is deep", () => {
    const original = new Element("a").attr("id", "1").add(new Element("b").addText("x"));
    const copy = original.clone().attr("id", "2").add(new Element("c"));
    copy.elements()[0]!.addText("y");
    assert.equal(canon(original), '<a id="1"><b>x</b></a>');
    assert.equal(canon(copy), '<a id="2"><b>xy</b><c></c></a>');
  });

  test("parse → canonical round trips a canonical document", () => {
    const src = '<a xmlns:p="urn:p" id="1"><p:b>x &amp; y</p:b><c></c></a>';
    assert.equal(canon(Xml.parse(src).getOrThrow()), src);
  });

  const hasXmllint = spawnSync("xmllint", ["--version"]).error === undefined;
  test("output is a fixed point of xmllint --c14n", { skip: !hasXmllint }, () => {
    const doc = new Element("factura")
      .attr("version", "1.1.0")
      .add(Element.leaf("razonSocial", 'A & B <C> "D" Ñandú\r\n'))
      .add(new Element("vacio"))
      .add(
        new Element("ds:Signature")
          .attr("xmlns:ds", "urn:ds")
          .attr("Id", "S\t1")
          .add(new Element("etsi:Q").attr("xmlns:etsi", "urn:etsi").attr("Target", "#S")),
      );
    const canonical = canon(doc);
    const path = join(mkdtempSync(join(tmpdir(), "c14n-")), "doc.xml");
    writeFileSync(path, canonical);
    const out = spawnSync("xmllint", ["--c14n", path], { encoding: "utf8" });
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout, canonical);
  });
});
