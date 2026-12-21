import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { AsyncResult, Bytes, Hex, Json, Iter, Result, Schema } from "@d4ario0/stdx";
import { Toml, Yaml } from "@d4ario0/stdx";
import { Xml } from "@d4ario0/stdx";
import * as z from "zod";

test("codecs compose with core generators, iterators and error constructors", () => {
  const parsed = Result.gen(function* () {
    const text = yield* Hex.decodeStr(Hex.encode('{"n":4}'));
    return yield* Json.decode(z.object({ n: z.number() }), text);
  });
  assert.deepEqual(parsed.getOrThrow(), { n: 4 });
  const invalid = Hex.random(-1);
  assert.ok(!invalid.ok && invalid.error instanceof Bytes.RandomBytesError);
  const events = Iter.collectResult(Iter.mapOk(Xml.events("<a><b/></a>"), event => event.type));
  assert.deepEqual(events.getOrThrow(), ["start", "start", "end", "end"]);
});

test("async decoders support chaining on success and parse failure", async () => {
  const schema = z.object({ n: z.string() });
  const valid = [
    Json.decodeAsync(schema, '{"n":"test"}'),
    Toml.decodeAsync(schema, 'n = "test"'),
    Yaml.decodeAsync(schema, "n: test"),
    Xml.decodeAsync(schema, ["<r><n>test</n></r>"]),
    Xml.shape(schema).getOrThrow().decodeAsync(["<r><n>test</n></r>"]),
  ];
  for (const task of valid) {
    assert.ok(task instanceof AsyncResult);
    const n: number = await task.map(value => value.n.length).getOrThrow();
    assert.equal(n, 4);
  }
  for (const task of [
    Json.decodeAsync(schema, "{"),
    Toml.decodeAsync(schema, "n ="),
    Yaml.decodeAsync(schema, "n: ["),
    Xml.decodeAsync(schema, ["<unclosed>"]),
  ]) {
    assert.ok(task instanceof AsyncResult);
    const failure = await task.map(() => assert.fail("unexpected success"));
    assert.ok(!failure.ok);
  }
});

test("schema defects retain their cause through sync and async decoding", async () => {
  const cause = new Error("validator failure");
  const sync = { "~standard": { version: 1, vendor: "test", validate() { throw cause; } } } as const;
  const asyncSchema = { "~standard": { ...sync["~standard"], validate: async () => { throw cause; } } };
  for (const result of [
    Json.decode(sync, "null"),
    Toml.decode(sync, "n = 1"),
    Yaml.decodeAll(sync, "n: 1"),
    await Json.decodeAsync(asyncSchema, "null"),
    await Toml.decodeAsync(asyncSchema, "n = 1"),
    await Yaml.decodeAsync(asyncSchema, "n: 1"),
    await Xml.decodeAsync(asyncSchema, ["<n>1</n>"]),
  ]) {
    assert.ok(!result.ok && result.error instanceof Schema.ValidatorError);
    assert.equal(result.error.cause, cause);
  }
});
