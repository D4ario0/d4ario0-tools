import { assertError } from "@d4ario0/stdx/Testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { HttpClient, MediaType, isHttpError } from "@d4ario0/stdx";
import * as Mime from "@d4ario0/stdx/Http/MediaType";
import * as z from "zod";

test("Content-Type parsing preserves quoted parameters and normalizes names", () => {
  assert.equal(Mime, MediaType);
  const parsed = Mime.parse(' Multipart/Form-Data ; Boundary="a;b=\\"X\\""; charset=UTF-8; CHARSET=other ').getOrThrow();
  assert.equal(parsed.type, "multipart");
  assert.equal(parsed.subtype, "form-data");
  assert.equal(parsed.essence, Mime.multipartFormData);
  assert.deepEqual({ ...parsed.parameters }, { boundary: 'a;b="X"', charset: "UTF-8" });
  const params = Mime.parse('text/plain; x=""; __proto__=ok').getOrThrow().parameters;
  assert.equal(Object.getPrototypeOf(params), null);
  assert.equal(params.x, "");
  assert.equal(params.__proto__, "ok");
});

test("guards recognize structured suffixes without consuming the response", () => {
  const response = new Response("<svg/>", { headers: { "Content-Type": Mime.svg } });
  assert.ok(Mime.isXml(response.headers.get("content-type")));
  assert.equal(response.bodyUsed, false);
  for (const type of [Mime.xml, "text/xml", "application/atom+xml; charset=utf-8"]) assert.ok(Mime.isXml(type));
  for (const type of [Mime.json, Mime.problemJson, "Application/Vnd.api+JSON; charset=UTF-8"]) assert.ok(Mime.isJson(type));
  for (const type of [null, undefined, Mime.html, "text/jsonp", "application/+json", "text/plain; note=xml"]) {
    assert.equal(Mime.isJson(type), false);
    assert.equal(Mime.isXml(type), false);
  }
});

test("invalid Content-Type headers return tagged errors", () => {
  for (const value of [null, "", "json", "text/", "text/*", "a/b/c", "text/xml, text/plain",
    "text/plain\r\n", "application/json; a", 'text/plain; x="unclosed', "text/plain; a=b junk"]) {
    const result = Mime.parse(value);
    assertError(result);
    assert.ok(result.error instanceof Mime.ParseError && isHttpError(result.error));
  }
});

test("JSON requests default to application/json and respect explicit media types", async () => {
  for (const contentType of [undefined, Mime.problemJson]) {
    const api = HttpClient.make("https://example.org", {
      fetch: async (_, init) => Response.json(new Headers(init?.headers).get("content-type")),
      routes: { create: HttpClient.post("/items", { input: z.object({ id: z.number() }), output: z.string() }) },
    });
    const result = await api.create({ body: { id: 1 }, headers: contentType ? { "Content-Type": contentType } : {} });
    assert.equal(result.getOrThrow(), contentType ?? Mime.json);
  }
});
