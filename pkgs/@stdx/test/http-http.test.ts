import { assertOk, assertError, unwrapError } from "@d4ario0/stdx/testing";
import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import * as z from "zod";
import * as v from "valibot";
import { Result } from "@d4ario0/stdx";
import { Fetch, HttpBody, Url, HttpStatus, FetchError, AbortError, TimeoutError } from "@d4ario0/stdx";
import * as http from "@d4ario0/stdx";
import * as urlModule from "@d4ario0/stdx/url";

test("public exports, relative references and origins", () => {
  assert.equal(http.Url, Url);
  assert.equal(urlModule.UrlParams, Url.UrlParams);
  assert.equal("UrlParams" in http, false);
  assertError(Url.parse("/abc"));
  const url = Url.parse("../abc", "https://example.org/a/b").getOrThrow();
  assert.equal(url.href, "https://example.org/abc");
  assert.ok(Url.isSameOrigin(url, new URL("https://example.org:443")));
  assert.ok(!Url.isSameOrigin(url, new URL("http://example.org")));
  assert.ok(!Url.isSameOrigin(new URL("data:,a"), new URL("data:,b")));
});

test("query edits preserve repeated values, empty strings, fragments and inputs", () => {
  const url = new URL("https://example.org/?a=&b=1&b=2#x");
  const updated = Url.withQuery(url, { b: ["+", "2"], c: "a b" });
  assert.equal(updated.search, "?a=&b=%2B&b=2&c=a+b");
  assert.equal(Url.withoutQuery(updated, ["b"]).href, "https://example.org/?a=&c=a+b#x");
  assert.equal(Url.withoutQuery(updated).href, "https://example.org/#x");
  assert.equal(Url.UrlParams.get(url.searchParams, "a"), "");
  assert.equal(Url.UrlParams.get(url.searchParams, "c"), undefined);
  assert.equal(url.search, "?a=&b=1&b=2");
  const fields = Url.UrlParams.parse("?__proto__=x&tag=a&tag=b");
  assert.deepEqual(Url.UrlParams.toRecord(fields).__proto__, ["x"]);
  assert.deepEqual(Url.UrlParams.decode(v.object({ tag: v.array(v.string()) }), fields).getOrThrow(),
    { tag: ["a", "b"] });
});

test("HTTP status constants and errors", () => {
  assert.equal(HttpStatus.OK, 200);
  assert.equal(HttpStatus.NotFound, 404);
  const err = (status: number) => HttpStatus.fromResponse(new Response(null, { status }));
  assert.ok(err(404) instanceof HttpStatus.NotFoundError);
  assert.equal(err(404)._tag, "HttpStatus.NotFoundError");
  assert.equal(err(429).status, 429);
  assert.ok(err(503) instanceof HttpStatus.ServiceUnavailableError);
  const other = err(418);
  assert.ok(other instanceof HttpStatus.StatusError);
  assert.equal(other.status, 418);
});

test("status errors match by tag, exhaustively and partially", () => {
  const err = (status: number) => HttpStatus.fromResponse(new Response(null, { status }));
  const describe = (e: HttpStatus.ResponseError) => e.match({
    "HttpStatus.BadRequestError": () => "bad",
    "HttpStatus.UnauthorizedError": () => "auth",
    "HttpStatus.ForbiddenError": () => "forbidden",
    "HttpStatus.NotFoundError": () => "missing",
    "HttpStatus.ConflictError": () => "conflict",
    "HttpStatus.UnprocessableContentError": () => "invalid",
    "HttpStatus.TooManyRequestsError": () => "slow down",
    "HttpStatus.BadGatewayError": () => "retry",
    "HttpStatus.ServiceUnavailableError": () => "retry",
    "HttpStatus.GatewayTimeoutError": () => "retry",
    "HttpClient.StatusError": e => `other ${e.status}`,
  });
  assert.deepEqual([404, 503, 418].map(c => describe(err(c))), ["missing", "retry", "other 418"]);
  const partial = (e: HttpStatus.ResponseError) => e._tag === "HttpStatus.NotFoundError" ? null : e;
  assert.equal(partial(err(404)), null);
  assert.equal(partial(err(500)) instanceof HttpStatus.StatusError, true);
});

test("Fetch preserves non-success responses and HttpStatus.check leaves them readable", async () => {
  const res = new Response("missing", { status: 404 });
  const r = await Fetch("/resource", { fetch: async () => res });
  assert.equal(r.getOrThrow(), res);
  const checked = HttpStatus.check(res);
  assertError(checked);
  assert.equal(await checked.error.response.text(), "missing");
  assertOk(HttpStatus.check(new Response()));
});

test("network failures, caller cancellation and timeout are distinct", async () => {
  const failed = await Fetch("/", { fetch: async () => { throw new TypeError(); } });
  assert.ok(unwrapError(failed) instanceof FetchError);
  const request = new Request("data:,ok", { signal: AbortSignal.abort() });
  const aborted = await Fetch(request, { timeout: 1000 });
  assert.ok(unwrapError(aborted) instanceof AbortError);
  const timeout = await Fetch("/", {
    timeout: 1,
    fetch: (_, init) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(new Response()), 500);
      init!.signal!.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(init!.signal!.reason);
      });
    }),
  });
  assert.ok(unwrapError(timeout) instanceof TimeoutError);
});

test("JSON decoding composes in Result.gen and separates read, syntax and validation", async () => {
  const schema = z.string().transform(async s => s.length);
  const response = new Response('"hello"');
  const result = await Result.gen(function* () {
    const n: number = yield* HttpBody.decode(schema, response);
    return n;
  });
  assert.equal(result.getOrThrow(), 5);
  const used = await HttpBody.json(response);
  assert.ok(unwrapError(used) instanceof HttpBody.ReadError);
  const bad = await HttpBody.decode(schema, new Response("?!"));
  assert.equal(unwrapError(bad)._tag, "Json.JsonError");
  const invalid = await HttpBody.decode(schema, new Response("42"));
  assert.equal(unwrapError(invalid)._tag, "SchemaError");
  const request = new Request("https://example.org", { method: "POST", body: "a" });
  assert.deepEqual((await HttpBody.bytes(request)).getOrThrow(), new Uint8Array([97]));
});

test("streams cancel on early exit and report one terminal read failure", async () => {
  let cancelled = false;
  const res = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array([42])); },
    cancel() { cancelled = true; },
  }));
  for await (const chunk of HttpBody.stream(res)) {
    assert.equal(chunk.getOrThrow()[0], 42);
    break;
  }
  assert.ok(cancelled);
  assert.equal(res.body?.locked, false);
  const broken = new Response(new ReadableStream({ start(c) { c.error(new Error()); } }));
  const chunks = await Array.fromAsync(HttpBody.stream(broken));
  assert.equal(chunks.length, 1);
  assertError(chunks[0]!);
  assert.deepEqual(await Array.fromAsync(HttpBody.stream(new Response())), []);
});

test("path joining preserves authority, relative paths, query and hash", () => {
  assert.equal(Url.join("/api///?lang=en#top", "/users/", "/42"), "/api/users/42?lang=en#top");
  assert.equal(Url.join("https://example.org", "a//b", "c?#"), "https://example.org/a//b/c%3F%23");
  assert.equal(Url.join("file:///", "/tmp", "notes"), "file:///tmp/notes");
  assert.equal(Url.join("", "users", "42"), "users/42");
  const base = new URL("https://example.org/api/?id=1");
  const next: URL = Url.join(base, "/items");
  assert.equal(next.href, "https://example.org/api/items?id=1");
  assert.equal(base.pathname, "/api/");
});

test("URL and parameter edits share query encoding for relative references", () => {
  const fields: Url.UrlParams.Fields = { tag: ["a b", "+"], flag: false, n: 0, old: null, keep: undefined };
  const path: string = Url.withQuery("../items?keep=1&old=x#x?y", fields);
  assert.equal(path, "../items?keep=1&tag=a+b&tag=%2B&flag=false&n=0#x?y");
  assert.deepEqual(Url.getQuery(path).tag, ["a b", "+"]);
  assert.equal(Url.withoutQuery(path, ["tag"]), "../items?keep=1&flag=false&n=0#x?y");
  assert.equal(Url.withoutQuery(path), "../items#x?y");
  assert.equal(Url.stringifyQuery(fields), Url.UrlParams.stringify(fields));
  assert.equal(Url.UrlParams.stringify(fields), "tag=a+b&tag=%2B&flag=false&n=0");
});
