import { test } from "vite-plus/test";
import { unwrapError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { Fetch } from "@d4ario0/stdx/http";
import { Redacted } from "@d4ario0/stdx";

type Call = { url: string; init: RequestInit; headers: Headers };

function stub(...responses: Array<Response | Error>) {
  const calls: Call[] = [];
  const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push({ url, init, headers: new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined)) });
    const next = responses.shift() ?? new Response("ok");
    if (next instanceof Error) throw next;
    return next;
  };
  return { calls, fetch };
}

test("returns any status as Ok without reading the body", async () => {
  const { fetch } = stub(new Response("nope", { status: 404 }));
  const res = await Fetch("https://example.com/missing", { fetch });
  const response = res.getOrThrow();
  assert.equal(response.status, 404);
  assert.equal(response.bodyUsed, false);
});

test("fills {name} path params, percent-encoded", async () => {
  const { calls, fetch } = stub();
  const res = await Fetch("https://example.com/users/{id}/files/{name}", { params: { id: 42, name: "a b/c" }, fetch });
  assert.ok(res.ok);
  assert.equal(calls[0]!.url, "https://example.com/users/42/files/a%20b%2Fc");
});

test("query merges into the URL: arrays repeat, null removes, undefined keeps", async () => {
  const { calls, fetch } = stub();
  await Fetch("https://example.com/users/{id}?keep=1&drop=x&page=1#top", {
    params: { id: 1 },
    query: { tag: ["a b", "c&d"], page: 2, drop: null, keep: undefined, empty: "" },
    fetch,
  });
  assert.equal(calls[0]!.url, "https://example.com/users/1?keep=1&page=2&tag=a+b&tag=c%26d&empty=#top");
});

test("query works with URL and Request inputs", async () => {
  const { calls, fetch } = stub(new Response("ok"), new Response("ok"));
  await Fetch(new URL("https://example.com/a?x=1"), { query: { y: 2 }, fetch });
  await Fetch(new Request("https://example.com/b", { method: "PUT", body: "p" }), { query: { z: true }, fetch });
  assert.deepEqual(calls.map(c => c.url), ["https://example.com/a?x=1&y=2", "https://example.com/b?z=true"]);
});

test("a placeholder in the query or fragment is BadUrlError", async () => {
  const { calls, fetch } = stub();
  const url: string = "https://example.com/search?q={q}";
  const res = await Fetch(url, { params: { q: "tea" }, fetch });
  assert.equal(!res.ok && res.error._tag, "Fetch.BadUrlError");
  assert.equal(calls.length, 0);
});

test("rejects missing, empty and dot path params before dispatch", async () => {
  const { calls, fetch } = stub();
  for (const id of ["", ".", ".."]) {
    const res = await Fetch("https://example.com/users/{id}", { params: { id }, fetch });
    assert.equal(!res.ok && res.error._tag, "Fetch.BadUrlError");
  }
  const url: string = "https://example.com/{id}";
  const missing = await Fetch(url, { params: {}, fetch });
  assert.equal(!missing.ok && missing.error._tag, "Fetch.BadUrlError");
  assert.equal(calls.length, 0);
});

test("bearer token function runs per attempt; explicit header wins", async () => {
  const { calls, fetch } = stub(new Response("", { status: 503 }), new Response("ok"));
  let n = 0;
  await Fetch("https://example.com", {
    auth: { type: "bearer", token: () => `t${++n}` },
    retry: { type: "fixed", attempts: 2, delay: 0 },
    fetch,
  });
  assert.deepEqual(calls.map(c => c.headers.get("authorization")), ["Bearer t1", "Bearer t2"]);

  const explicit = stub();
  await Fetch("https://example.com", {
    headers: { authorization: "Custom x" },
    auth: { type: "basic", username: "u", password: Redacted.make("p") },
    fetch: explicit.fetch,
  });
  assert.equal(explicit.calls[0]!.headers.get("authorization"), "Custom x");
});

test("basic auth encodes username:password", async () => {
  const { calls, fetch } = stub();
  await Fetch("https://example.com", { auth: { type: "basic", username: "u", password: "p" }, fetch });
  assert.equal(calls[0]!.headers.get("authorization"), "Basic dTpw");
});

test("retries transient statuses and network errors, returns the last response", async () => {
  const { calls, fetch } = stub(new TypeError("reset"), new Response("", { status: 502 }), new Response("", { status: 500 }));
  const res = await Fetch("https://example.com", { retry: { type: "linear", attempts: 3, delay: 1 }, fetch });
  assert.equal(res.getOrThrow().status, 500);
  assert.equal(calls.length, 3);
});

test("onRetry reports each retried response or network error, not the final attempt", async () => {
  const { fetch } = stub(new TypeError("reset"), new Response("", { status: 503 }), new Response("ok"));
  const events: Array<[number, number, number | string]> = [];
  const res = await Fetch("https://example.com", {
    retry: {
      attempts: 3,
      type: "fixed",
      delay: 1,
      jitter: false,
      onRetry: e => events.push([e.retry, e.delay, e.response ? e.response.status : e.error._tag]),
    },
    fetch,
  });
  assert.equal(res.getOrThrow().status, 200);
  assert.deepEqual(events, [[1, 1, "HttpClient.FetchError"], [2, 1, 503]]);
});

test("shouldRetry overrides the default statuses", async () => {
  const { calls, fetch } = stub(new Response("", { status: 404 }), new Response("ok"));
  const res = await Fetch("https://example.com", {
    retry: { attempts: 3, delay: 0, shouldRetry: r => r.status === 404 },
    fetch,
  });
  assert.equal(res.ok && res.value.status, 200);
  assert.equal(calls.length, 2);
});

test("does not retry non-idempotent methods without an Idempotency-Key", async () => {
  const post = stub(new Response("", { status: 503 }));
  await Fetch("https://example.com", { method: "POST", body: "x", retry: { attempts: 3, delay: 0 }, fetch: post.fetch });
  assert.equal(post.calls.length, 1);

  const keyed = stub(new Response("", { status: 503 }));
  await Fetch("https://example.com", {
    method: "POST",
    body: "x",
    headers: { "idempotency-key": "k" },
    retry: { attempts: 2, delay: 0 },
    fetch: keyed.fetch,
  });
  assert.equal(keyed.calls.length, 2);
});

test("invalid retry settings fail before dispatch", async () => {
  const { calls, fetch } = stub();
  const res = await Fetch("https://example.com", { retry: { attempts: 0 }, fetch });
  assert.equal(!res.ok && res.error._tag, "Schedule.InvalidPolicy");
  assert.equal(calls.length, 0);
});

test("network failure is FetchError, caller abort is AbortError, timeout is TimeoutError", async () => {
  const failed = await Fetch("https://example.com", { fetch: stub(new TypeError("dns")).fetch });
  assert.equal(!failed.ok && failed.error._tag, "HttpClient.FetchError");

  const hang = (_: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));

  const controller = new AbortController();
  const aborted = Fetch("https://example.com", { signal: controller.signal, fetch: hang });
  controller.abort();
  assert.equal(((await aborted) as { error: { _tag: string } }).error._tag, "HttpClient.AbortError");

  const timed = await Fetch("https://example.com", { timeout: 5, fetch: hang });
  assert.equal(!timed.ok && timed.error._tag, "HttpClient.TimeoutError");
});

test("timeout interrupts a retry wait", async () => {
  const { fetch } = stub(new Response("", { status: 503 }));
  const res = await Fetch("https://example.com", { timeout: 10, retry: { type: "fixed", attempts: 2, delay: 10_000, jitter: false }, fetch });
  assert.equal(!res.ok && res.error._tag, "HttpClient.TimeoutError");
});

test("Request input is cloned per retry", async () => {
  const { calls, fetch } = stub(new Response("", { status: 503 }), new Response("ok"));
  const request = new Request("https://example.com/r", { method: "PUT", body: "payload" });
  const res = await Fetch(request, { retry: { attempts: 2, delay: 0 }, fetch });
  assert.equal(res.ok && res.value.status, 200);
  assert.equal(calls.length, 2);
});

// Type-level: params are required when the literal URL has placeholders.
async function types() {
  // @ts-expect-error missing params
  await Fetch("https://example.com/{id}");
  // @ts-expect-error wrong key
  await Fetch("https://example.com/{id}", { params: { other: 1 } });
  await Fetch("https://example.com/{id}", { params: { id: 1 } });
  await Fetch("https://example.com/plain");
  // Placeholders after ? or # are not path params.
  await Fetch("https://example.com/{id}?q={q}", { params: { id: 1 } });
  // @ts-expect-error query placeholders are not params keys
  await Fetch("https://example.com/{id}?q={q}", { params: { id: 1, q: 2 } });
}
void types;

test("caller signal interrupts a retry wait with AbortError", async () => {
  const { calls, fetch } = stub(new Response("", { status: 503 }));
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 10);
  const res = await Fetch("https://example.com", {
    signal: controller.signal,
    retry: { type: "fixed", attempts: 2, delay: 10_000, jitter: false },
    fetch,
  });
  assert.equal(!res.ok && res.error._tag, "HttpClient.AbortError");
  assert.equal(calls.length, 1);
});

test("jitter is on by default and scales each delay; false keeps the base schedule", async () => {
  const waits = async (retry: Fetch.Retry) => {
    const { fetch } = stub(new Response("", { status: 503 }), new Response("", { status: 503 }));
    const started = performance.now();
    await Fetch("https://example.com", { retry, fetch });
    return performance.now() - started;
  };
  // A fixed random of 0 removes every wait; jitter: false keeps 2 x 40 ms.
  assert.ok((await waits({ type: "fixed", attempts: 3, delay: 40, jitter: () => 0 })) < 30);
  assert.ok((await waits({ type: "fixed", attempts: 3, delay: 40, jitter: false })) >= 75);
});

test("an out-of-range jitter source is InvalidPolicy", async () => {
  const { fetch } = stub(new Response("", { status: 503 }));
  const res = await Fetch("https://example.com", { retry: { attempts: 2, delay: 1, jitter: () => 2 }, fetch });
  assert.equal(!res.ok && res.error._tag, "Schedule.InvalidPolicy");
});

test("BadUrlError for unfilled placeholders, stray braces and unparseable URLs; relative URLs pass", async () => {
  const { calls, fetch } = stub();
  const unfilled: string = "https://example.com/users/{id}";
  for (const url of [unfilled, "https://example.com/a}b", "https://exa mple.com/", "http://[::1/"]) {
    const res = await Fetch(url, { fetch });
    assert.equal(!res.ok && res.error._tag, "Fetch.BadUrlError", url);
  }
  const missing = await Fetch(unfilled, { params: {}, fetch });
  const error = unwrapError(missing);
  assert.ok(error._tag === "Fetch.BadUrlError");
  assert.deepEqual({ param: error.param, url: error.url }, { param: "id", url: unfilled });
  assert.equal(calls.length, 0);

  assert.ok((await Fetch("/api/items?x=%7B1%7D", { fetch })).ok);
  assert.equal(calls[0]!.url, "/api/items?x=%7B1%7D");
});
