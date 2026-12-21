import { test, describe } from "vite-plus/test";
import assert from "node:assert/strict";
import { type Result, AsyncIter } from "@d4ario0/stdx";
import { Xml } from "@d4ario0/stdx";

type Outcome = { events: string[]; error?: { message: string; line?: number; column?: number } };

const show = (e: Xml.Event) =>
  e.type === "start" ? `start:${e.name}[${e.attrs.map((a) => a.join("=")).join(",")}]` : e.type === "end" ? `end:${e.name}` : `text:${e.text}`;
const merge = (evs: string[]) => {
  const out: string[] = [];
  for (const e of evs) {
    if (e.startsWith("text:") && out.at(-1)?.startsWith("text:")) out[out.length - 1] += e.slice(5);
    else out.push(e);
  }
  return out;
};
const outcome = async (items: AsyncIterable<Result<Xml.Event, Xml.ParseError>> | Iterable<Result<Xml.Event, Xml.ParseError>>): Promise<Outcome> => {
  const events: string[] = [];
  let error: Outcome["error"];
  for await (const r of items) {
    if (!r.ok) { error = { message: r.error.message, line: r.error.line, column: r.error.column }; break; }
    events.push(show(r.value));
  }
  return { events: merge(events), error };
};
const bytes = (s: string) => new TextEncoder().encode(s);
const splitEvery = (s: string, n: number) => { const o: string[] = []; for (let i = 0; i < s.length; i += n) o.push(s.slice(i, i + n)); return o; };
const run = (chunks: Array<string | Uint8Array>, options?: Xml.ParseOptions) => outcome(Xml.eventsAsync(chunks, options));

describe("Xml.eventsAsync", () => {
  const doc =
    '<?xml version="1.0" encoding="UTF-8"?>\n<!-- c --><r xmlns="urn:x" a=\'1\' b="x &amp; y > z"><i id="1">a &lt; b &#233;&#x1F600; é😀</i><e/><![CDATA[<z>]]> t<?pi data?></r><!-- end -->\n';

  test("matches the sync scanner for every chunk size, as strings and as single bytes", async () => {
    const expected = await outcome(Xml.events(doc));
    assert.equal(expected.error, undefined);
    for (const n of [1, 2, 3, 5, 8, 13, 64, doc.length]) assert.deepEqual(await run(splitEvery(doc, n)), expected, `size ${n}`);
    assert.deepEqual(await run(Array.from(bytes(doc), (b) => new Uint8Array([b]))), expected, "byte at a time");
  });

  test("a character split across byte chunks is fine; invalid or truncated UTF-8 is an error", async () => {
    const all = bytes("<a>é😀</a>");
    const split = [all.slice(0, 5), all.slice(5, 8), all.slice(8)]; // cuts both characters in half
    assert.deepEqual((await run(split)).events, ["start:a[]", "text:é😀", "end:a"]);
    assert.equal((await run([bytes("<a>"), new Uint8Array([0xff]), bytes("</a>")])).error?.message, "Invalid UTF-8");
    assert.equal((await run([bytes("<a>x</a>"), bytes("😀").slice(0, 2)])).error?.message, "Invalid UTF-8");
  });

  test("boundaries inside entities, CRLF, ]]>, comments, surrogate pairs and the BOM", async () => {
    const cases: Array<[string[], string[]]> = [
      [["<a>x &a", "mp; y</a>"], ["start:a[]", "text:x & y", "end:a"]],
      [["<a>x&", "#x1F6", "00;y</a>"], ["start:a[]", "text:x😀y", "end:a"]],
      [["<a>l1\r", "\nl2\r", "l3</a>"], ["start:a[]", "text:l1\nl2\nl3", "end:a"]],
      [["<a><!-", "- c -", "-><b/></a>"], ["start:a[]", "start:b[]", "end:b", "end:a"]],
      [["<a><![CD", "ATA[x]", "]]", "> y</a>"], ["start:a[]", "text:x] y", "end:a"]],
      [["﻿<a>", "\uD83D", "\uDE00</a>"], ["start:a[]", "text:😀", "end:a"]],
      [["<a x='>", "' y=\">\"", "/>"], ["start:a[x=>,y=>]", "end:a"]],
    ];
    for (const [chunks, events] of cases) assert.deepEqual((await run(chunks)).events, events, JSON.stringify(chunks));
    // "]]>" in text is an error wherever it is split
    for (const chunks of [["<a>x]]", "></a>"], ["<a>x]", "]>", "</a>"], ["<a>x", "]]>", "</a>"]]) {
      assert.equal((await run(chunks)).error?.message, "']]>' is not allowed in text", JSON.stringify(chunks));
    }
  });

  test("errors carry the same message, line and column as the sync scanner", async () => {
    for (const bad of ["<a>\n  <b>\n  </c>\n</a>", "<a>&nbsp;</a>", "<a x='1' x='2'/>", "<a><b></a>", "<a/><b/>", "</a>", "<a>", "<a>\n\n  &x"]) {
      const expected = await outcome(Xml.events(bad));
      assert.ok(expected.error, bad);
      for (const n of [1, 2, 5, bad.length]) assert.deepEqual((await run(splitEvery(bad, n))).error, expected.error, `${JSON.stringify(bad)} / ${n}`);
    }
  });

  test("events arrive as soon as their text does, not at the end", async () => {
    let pulls = 0;
    async function* source() {
      for (const c of ["<a>", "<b>hi</b>", "</a>"]) { pulls++; yield c; }
    }
    const seen: Array<[string, number]> = [];
    for await (const r of Xml.eventsAsync(source())) seen.push([show(r.getOrThrow()), pulls]);
    assert.deepEqual(seen, [
      ["start:a[]", 1],
      ["start:b[]", 2], ["text:hi", 2], ["end:b", 2],
      ["end:a", 3],
    ]);
  });

  test("an error ends the stream and closes the source; so does breaking out", async () => {
    let closed = 0;
    async function* source(chunks: string[]) {
      try { for (const c of chunks) yield c; } finally { closed++; }
    }
    const out = await outcome(Xml.eventsAsync(source(["<a>", "</b>", "never read"])));
    assert.equal(out.error?.message, "<a> closed by </b>");
    assert.equal(closed, 1);
    for await (const r of Xml.eventsAsync(source(["<a>", "<b/>", "</a>"]))) { r.getOrThrow(); break; }
    assert.equal(closed, 2);
  });

  test("limits apply across chunks", async () => {
    assert.equal((await run(["<a>", "x".repeat(60), "</a>"], { maxInput: 50 })).error?.message, "input too large");
    assert.equal((await run(splitEvery("<a>".repeat(40) + "</a>".repeat(40), 7), { maxDepth: 32 })).error?.message, "nested too deeply");
  });

  test("a document that ends early or never closes is reported at the end of input", async () => {
    assert.equal((await run(["<a><b>"])).error?.message, "<b> is not closed");
    assert.equal((await run(["<a><![CDATA[never"])).error?.message, "unterminated CDATA section");
    assert.equal((await run(["<a x='1"])).error?.message, "unterminated attribute value");
    assert.equal((await run([])).error?.message, "expected the root element");
    assert.equal((await run(["<a/>", "\n", "<!-- x -->", "junk"])).error?.message, "content after the root element");
  });

  test("works with a ReadableStream and AsyncIter helpers", async () => {
    const rs = new ReadableStream<Uint8Array>({
      start(c) { for (const part of splitEvery("<l><i>1</i><i>2</i><i>3</i></l>", 4)) c.enqueue(bytes(part)); c.close(); },
    });
    const starts = await AsyncIter.collectResult(
      AsyncIter.mapOk(AsyncIter.filter(Xml.eventsAsync(rs), (r) => !r.ok || (r.value.type === "start" && r.value.name === "i")), (e) => e.type),
    );
    assert.deepEqual(starts.getOrThrow(), ["start", "start", "start"]);
  });

  test("a huge token fed in tiny chunks is linear, not quadratic", async () => {
    const t0 = performance.now();
    // 1 MB comment, 1 MB CDATA and a 300 KB start tag, one character at a time.
    for (const body of ["<a><!--" + "x".repeat(1_000_000) + "--></a>", "<a><![CDATA[" + "x".repeat(1_000_000) + "]]></a>", "<a " + 'k="v" '.repeat(1) + 'z="' + "y".repeat(300_000) + '"/>']) {
      const out = await outcome(Xml.eventsAsync(splitEvery(body, 1), { maxInput: 1 << 24 }));
      assert.equal(out.error, undefined);
    }
    assert.ok(performance.now() - t0 < 20_000, `took ${Math.round(performance.now() - t0)} ms`);
    // Above the 20 s budget so the assertion decides; linear takes ~5 s, quadratic would take hours.
  }, 30_000);
});

describe("differential: random mutations, sync vs every chunking", () => {
  let seed = 20260101;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)]!;
  const bases = [
    '<?xml version="1.0"?>\n<!-- c --><r xmlns="urn:x" xmlns:p="urn:p" a=\'1\' b="x &amp; y"><p:i id="1">a &lt; b &#233;&#x1F600;</p:i><e/><![CDATA[<z>]]> t<?pi data?></r><!-- end -->\n',
    '<a><b>text</b><c d="1"/>tail &amp; more</a>',
    '﻿<root>\r\n  <x>é😀</x>\r\n</root>',
    '<a x="v&#10;w&#9;z">line1\nline2\rline3</a>',
    "<a><![CDATA[]]]]><![CDATA[>]]></a>",
  ];
  const junk = ["<", ">", "&", ";", '"', "'", "/", "=", "!", "?", "-", "[", "]", " ", "\r", "\n", "é", "😀", "\u0001", "\uD800", "&amp;", "<!--", "-->", "<![CDATA[", "]]>", "</a>", "<a>", "xml", ":"];
  const mutate = (s: string) => {
    let out = s;
    for (let n = 0; n < 1 + Math.floor(rnd() * 3); n++) {
      const at = Math.floor(rnd() * (out.length + 1));
      const k = rnd();
      out = k < 0.4 ? out.slice(0, at) + pick(junk) + out.slice(at) : k < 0.7 ? out.slice(0, at) + out.slice(at + 1 + Math.floor(rnd() * 3)) : out.slice(0, at) + pick(junk) + out.slice(at + 1);
    }
    return out;
  };

  // When a document fails inside a run of text, streaming has already delivered the clean part of
  // that run, which the sync scanner never emits. The error, and everything before the text, must agree.
  const trimmed = (o: Outcome): Outcome =>
    o.error && o.events.at(-1)?.startsWith("text:") ? { ...o, events: o.events.slice(0, -1) } : o;

  test("3000 documents, 6 chunkings each, plus byte-at-a-time", async () => {
    let ok = 0, bad = 0;
    for (let t = 0; t < 3000; t++) {
      const doc = t < bases.length ? bases[t]! : mutate(pick(bases));
      const sync = await outcome(Xml.events(doc));
      sync.error ? bad++ : ok++;
      // The sync scanner validates characters up front, so a document with a bad character and an
      // earlier syntax error reports the character; streaming reports the earlier error.
      const charError = sync.error?.message.includes("is not allowed in XML");
      const chunkings = [[doc], splitEvery(doc, 1), splitEvery(doc, 2), splitEvery(doc, 3), splitEvery(doc, 7), splitEvery(doc, 64)];
      for (const chunks of chunkings) {
        const got = await run(chunks);
        if (charError) { assert.ok(got.error, `expected an error: ${JSON.stringify(doc)}`); continue; }
        assert.deepEqual(trimmed(got), trimmed(sync), `${JSON.stringify(doc)} in ${chunks.length} chunks`);
      }
      if (!/[\uD800-\uDFFF]/.test(doc.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "")) && !charError) {
        assert.deepEqual(trimmed(await run(Array.from(bytes(doc), (b) => new Uint8Array([b])))), trimmed(sync), `bytes: ${JSON.stringify(doc)}`);
      }
    }
    assert.ok(ok > 200 && bad > 200, `corpus should mix valid and invalid (ok=${ok}, bad=${bad})`);
  });
});
