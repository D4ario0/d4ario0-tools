import { assertError, unwrap, unwrapError } from "@d4ario0/stdx/Testing";
import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { Toml } from "@d4ario0/stdx";

test("toml", () => {
  const r = Toml.parse(`
title = "x"
port = 8_080
on = true
d = 1979-05-27T07:32:00Z
local = 07:32
[server]
hosts = ["a", 'b']
inline = { k = 1, n.m = 2 }
[[items]]
id = 1
[[items]]
id = 2
`);
  const t = unwrap(r) as any;
  assert.equal(t.port, 8080);
  assert.ok(t.d instanceof Date);
  assert.equal(t.local, "07:32:00");
  assert.deepEqual(t.server.hosts, ["a", "b"]);
  assert.equal(t.server.inline.n.m, 2);
  assert.equal(t.items.length, 2);
});

test("toml errors carry position", () => {
  const r = Toml.parse("a = 1\nb = ");
  assertError(r);
  assert.equal(r.error._tag, "Toml.ParseError");
  assert.match(r.error.message, /line 2/);
  assertError(Toml.parse("a = 1\na = 2"));
  assertError(Toml.parse("[t]\n[t]"));
  assertError(Toml.parse("n = 9007199254740993"));
});

import * as Yaml from "@d4ario0/stdx/Encoding/Yaml";

test("yaml", () => {
  assert.deepEqual(Yaml.parse("a: 1\nb: [x, y]").getOrThrow(), { a: 1, b: ["x", "y"] });
  const bad = Yaml.parse("a: [1,");
  assert.equal(unwrapError(bad)._tag, "Yaml.ParseError");
  assertError(Yaml.parse("a: 1\n---\nb: 2"));
  assert.deepEqual(Yaml.parseAll("a: 1\n---\nb: 2").getOrThrow(), [{ a: 1 }, { b: 2 }]);
  assertError(Yaml.parseAll("a: [1,"));
  assert.equal(Yaml.stringify({ a: [1, 2] }).getOrThrow(), "a:\n  - 1\n  - 2\n");
  assert.equal(Yaml.parse("").getOrThrow(), null);
});

import * as zYaml from "zod";
import * as vYaml from "valibot";

test("Yaml.decode validates parsed YAML with any Standard Schema", async () => {
  const Z = zYaml.object({ port: zYaml.number(), hosts: zYaml.array(zYaml.string()) });
  assert.deepEqual(Yaml.decode(Z, "port: 8080\nhosts: [a, b]").getOrThrow(), { port: 8080, hosts: ["a", "b"] });
  const V = vYaml.object({ port: vYaml.number() });
  assert.deepEqual(Yaml.decode(V, "port: 1").getOrThrow(), { port: 1 });

  const wrong = Yaml.decode(Z, "port: high\nhosts: []");
  assertError(wrong);
  assert.equal(wrong.error._tag, "SchemaError");
  assert.match(wrong.error.message, /port/);
  const broken = Yaml.decode(Z, "port: [");
  assert.equal(unwrapError(broken)._tag, "Yaml.ParseError");

  assert.deepEqual((await Yaml.decodeAsync(Z, "port: 2\nhosts: []")).getOrThrow(), { port: 2, hosts: [] });
  assert.deepEqual(Yaml.decodeAll(vYaml.object({ n: vYaml.number() }), "n: 1\n---\nn: 2").getOrThrow(), [{ n: 1 }, { n: 2 }]);
  const second = Yaml.decodeAll(vYaml.object({ n: vYaml.number() }), "n: 1\n---\nn: x");
  assert.equal(unwrapError(second)._tag, "SchemaError");
});

import * as JsonDecode from "@d4ario0/stdx/Encoding/Json";
import * as TomlDecode from "@d4ario0/stdx/Encoding/Toml";

test("Json.decode and Toml.decode validate with any Standard Schema", async () => {
  const Z = zYaml.object({ port: zYaml.number() });
  const V = vYaml.object({ port: vYaml.number() });
  assert.deepEqual(JsonDecode.decode(Z, '{"port":8080}').getOrThrow(), { port: 8080 });
  assert.deepEqual(TomlDecode.decode(V, "port = 8080").getOrThrow(), { port: 8080 });
  assert.deepEqual((await JsonDecode.decodeAsync(V, '{"port":1}')).getOrThrow(), { port: 1 });
  assert.deepEqual((await TomlDecode.decodeAsync(Z, "port = 2")).getOrThrow(), { port: 2 });

  const badJson = JsonDecode.decode(Z, "{");
  assert.equal(unwrapError(badJson)._tag, "Json.JsonError");
  const badToml = TomlDecode.decode(Z, "port =");
  assert.equal(unwrapError(badToml)._tag, "Toml.ParseError");
  const rejected = JsonDecode.decode(Z, '{"port":"x"}');
  assertError(rejected);
  assert.equal(rejected.error._tag, "SchemaError");
  assert.match(rejected.error.message, /port/);
  const rejectedToml = TomlDecode.decode(V, 'port = "x"');
  assert.equal(unwrapError(rejectedToml)._tag, "SchemaError");
});

test("YAML streams round-trip and unsupported values return tagged errors", () => {
  const docs = [{ version: "1" }, ["true", false]];
  assert.deepEqual(Yaml.parseAll(Yaml.stringifyAll(docs).getOrThrow()).getOrThrow(), docs);
  const bad = Yaml.stringify({ id: 1n });
  assert.equal(unwrapError(bad)._tag, "Yaml.StringifyError");
  assertError(Yaml.parse("port: !custom 8080"));
  assert.deepEqual(Yaml.parse("port: !!str 8080").getOrThrow(), { port: "8080" });
});
