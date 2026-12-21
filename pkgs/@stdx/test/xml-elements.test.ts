import { test, describe } from "vite-plus/test";
import assert from "node:assert/strict";
import type { Result } from "@d4ario0/stdx";
import { Xml } from "@d4ario0/stdx";

async function* chunked(s: string, n: number) {
  for (let i = 0; i < s.length; i += n) yield s.slice(i, i + n);
}
const collect = async (src: AsyncIterable<Result<Xml.Element, Xml.ParseError>>) => {
  const ok: Xml.Element[] = [];
  let err: Xml.ParseError | undefined;
  for await (const r of src) {
    if (r.ok) ok.push(r.value);
    else err = r.error;
  }
  return { ok, err };
};
const canon = (e: Xml.Element) => e.canonical().getOrThrow();

const DOC = `<?xml version="1.0"?>
<lote xmlns="urn:l" xmlns:x="urn:x">
  <meta><factura id="skip"/></meta>
  <factura id="1"><a>Uno &amp; más</a><x:b>2</x:b><factura id="inner"/></factura>
  <factura id="2"/>
  <otro><factura id="deep"/></otro>
  <x:factura id="3">t</x:factura>
</lote>`;

describe("Xml.elements", () => {
  test("collects matching children of the root and skips the rest", async () => {
    const { ok, err } = await collect(Xml.elements([DOC], ["lote", "factura"]));
    assert.equal(err, undefined);
    assert.deepEqual(ok.map((e) => e.getAttr("id")), ["1", "2", "3"]);
    assert.equal(ok[0]!.get("a")!.value(), "Uno & más");
    assert.equal(ok[0]!.uri, "urn:l");
    assert.equal(ok[2]!.uri, "urn:x"); // matched by local name, any prefix
    // the nested factura is part of the first record, not a record itself
    assert.equal(ok[0]!.getAll("factura").length, 1);
  });

  test("same result for every chunking and for bytes", async () => {
    const want = (await collect(Xml.elements([DOC], ["lote", "factura"]))).ok.map(canon);
    for (const n of [1, 2, 3, 7, 50]) {
      const { ok, err } = await collect(Xml.elements(chunked(DOC, n), ["lote", "factura"]));
      assert.equal(err, undefined);
      assert.deepEqual(ok.map(canon), want);
    }
    const bytes = new TextEncoder().encode(DOC);
    const parts = Array.from({ length: Math.ceil(bytes.length / 5) }, (_, i) => bytes.subarray(i * 5, i * 5 + 5));
    assert.deepEqual((await collect(Xml.elements(parts, ["lote", "factura"]))).ok.map(canon), want);
  });

  test("Clark notation and wildcards", async () => {
    const uris = async (p: string[]) => (await collect(Xml.elements([DOC], p))).ok.map((e) => e.getAttr("id"));
    assert.deepEqual(await uris(["lote", "{urn:x}factura"]), ["3"]);
    assert.deepEqual(await uris(["lote", "{urn:l}factura"]), ["1", "2"]);
    assert.deepEqual(await uris(["lote", "{}factura"]), []);
    assert.deepEqual(await uris(["lote", "{*}factura"]), ["1", "2", "3"]);
    assert.deepEqual(await uris(["*", "otro", "factura"]), ["deep"]);
    assert.deepEqual(await uris(["lote", "meta", "factura"]), ["skip"]);
  });

  test("a path that does not start at the root matches nothing; the root itself can match", async () => {
    assert.deepEqual((await collect(Xml.elements([DOC], ["factura"]))).ok, []);
    const root = (await collect(Xml.elements(["<a><b/></a>"], ["a"]))).ok;
    assert.equal(canon(root[0]!), "<a><b></b></a>");
  });

  test("an empty path yields a ParseError", async () => {
    const { err } = await collect(Xml.elements(["<a/>"], []));
    assert.ok(err instanceof Xml.ParseError);
  });

  test("errors in skipped parts still end the stream, after earlier records", async () => {
    const { ok, err } = await collect(Xml.elements(["<l><r id='1'/><skip><b></skip><r id='2'/></l>"], ["l", "r"]));
    assert.deepEqual(ok.map((e) => e.getAttr("id")), ["1"]);
    assert.match(err!.message, /closed by/);
    const ns = await collect(Xml.elements(["<l><skip><p:z/></skip><r/></l>"], ["l", "r"]));
    assert.match(ns.err!.message, /undeclared namespace prefix p/);
  });

  test("maxElementSize applies per collected element, not to the document", async () => {
    const doc = `<l>${"<r>0123456789</r>".repeat(50)}</l>`;
    const fine = await collect(Xml.elements([doc], ["l", "r"], { maxElementSize: 20 }));
    assert.equal(fine.ok.length, 50);
    const big = await collect(Xml.elements([`<l><r>${"x".repeat(100)}</r></l>`], ["l", "r"], { maxElementSize: 20 }));
    assert.equal(big.ok.length, 0);
    assert.match(big.err!.message, /too large/);
  });

  test("breaking out early closes the source", async () => {
    let closed = false;
    async function* src() {
      try {
        yield "<l><r/><r/><r/>";
        yield "<r/></l>";
      } finally {
        closed = true;
      }
    }
    for await (const r of Xml.elements(src(), ["l", "r"])) {
      r.getOrThrow();
      break;
    }
    assert.equal(closed, true);
  });
});

describe("Xml.eventChunks", () => {
  const flat = async (src: AsyncIterable<Result<ReadonlyArray<Xml.Event>, Xml.ParseError>>) => {
    const events: Xml.Event[] = [];
    let batches = 0;
    let err: Xml.ParseError | undefined;
    for await (const r of src) {
      if (r.ok) {
        batches++;
        events.push(...r.value);
      } else err = r.error;
    }
    return { events, batches, err };
  };
  const merged = (evs: Xml.Event[]) => {
    const out: string[] = [];
    for (const e of evs) {
      const t = e.type === "text" ? `text:${e.text}` : `${e.type}:${e.name}`;
      if (t.startsWith("text:") && out.at(-1)?.startsWith("text:")) out[out.length - 1] += t.slice(5);
      else out.push(t);
    }
    return out;
  };

  test("same events as eventsAsync, in one array per chunk", async () => {
    const want: Xml.Event[] = [];
    for await (const r of Xml.eventsAsync(chunked(DOC, 40))) want.push(r.getOrThrow());
    const { events, batches, err } = await flat(Xml.eventChunks(chunked(DOC, 40)));
    assert.equal(err, undefined);
    assert.deepEqual(events, want);
    assert.ok(batches <= Math.ceil(DOC.length / 40) + 1);
    assert.ok(batches < want.length / 2); // far fewer iterations than events
  });

  test("events before an error arrive first, then the Err", async () => {
    const { events, err } = await flat(Xml.eventChunks(chunked("<a><b>hi</b><c></a>", 5)));
    assert.deepEqual(merged(events).slice(0, 4), ["start:a", "start:b", "text:hi", "end:b"]);
    assert.match(err!.message, /closed by/);
  });
});
