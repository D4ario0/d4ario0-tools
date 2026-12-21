import { assertError } from "@d4ario0/stdx/Testing";
import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { Cookies } from "@d4ario0/stdx";
import * as http from "@d4ario0/stdx";
import * as cookies from "@d4ario0/stdx/Http/Cookies";

const { CookieJar } = Cookies;

test("Cookies exports the jar and no header primitives", () => {
  assert.equal(Cookies, http.Cookies);
  assert.equal(Cookies, cookies);
  for (const removed of ["parse", "get", "stringify", "serialize", "remove"]) assert.equal(removed in Cookies, false, removed);
});

test("a jar reads the request Cookie header", () => {
  assert.equal(CookieJar.fromHeader(null).get("theme"), undefined);
  assert.equal(CookieJar.fromHeader("").get("constructor"), undefined);
  assert.equal(CookieJar.fromHeader("empty=").get("empty"), "");
  const jar = CookieJar.fromHeader(' id="a+b=="; broken; id=second; =bad; bad name=x; a=%ZZ; __proto__=ok');
  const all = jar.getAll();
  assert.equal(Object.getPrototypeOf(all), null);
  assert.deepEqual({ ...all }, { id: "a+b==", a: "%ZZ", ["__proto__"]: "ok" });
  const request = new Request("https://example.org", { headers: { cookie: "theme=dark; lang=en" } });
  assert.equal(CookieJar.fromRequest(request).get("theme"), "dark");
});

test("reads see the jar's own changes", () => {
  const jar = CookieJar.fromHeader("theme=dark; lang=en");
  jar.set("theme", "light");
  jar.set("extra", "1");
  jar.delete("lang");
  assert.equal(jar.get("theme"), "light");
  assert.equal(jar.get("lang"), undefined);
  assert.deepEqual({ ...jar.getAll() }, { theme: "light", extra: "1" });
});

test("cookies round-trip delimiters, percent signs and Unicode through Set-Cookie", () => {
  const fields = { name: "café; 100%=", empty: "" };
  const jar = CookieJar.fromHeader(null);
  for (const [name, value] of Object.entries(fields)) jar.set(name, value);
  const headers = new Headers();
  jar.applyTo(headers).getOrThrow();
  assert.deepEqual(headers.getSetCookie(), ["name=caf%C3%A9%3B%20100%25%3D", "empty="]);
  const cookieHeader = headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  assert.deepEqual({ ...CookieJar.fromHeader(cookieHeader).getAll() }, fields);
});

test("response cookies and deletion preserve scope, and the last change for a name wins", () => {
  const scope = { domain: "example.org", path: "/app", secure: true };
  const jar = CookieJar.fromHeader(null);
  jar.set("id", "ignored", scope);
  jar.set("id", "a;b", { ...scope, maxAge: 60, httpOnly: true, sameSite: "none", partitioned: true });
  jar.delete("old", scope);
  const headers = new Headers();
  jar.applyTo(headers).getOrThrow();
  assert.deepEqual(headers.getSetCookie(), [
    "id=a%3Bb; Max-Age=60; Domain=example.org; Path=/app; HttpOnly; Secure; SameSite=None; Partitioned",
    "old=; Max-Age=0; Domain=example.org; Path=/app; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure",
  ]);
});

test("applyTo appends each change once and keeps earlier response headers", () => {
  const jar = CookieJar.fromHeader(null);
  const headers = new Headers();
  headers.append("Set-Cookie", "other=1");
  jar.set("a", "1");
  jar.applyTo(headers).getOrThrow();
  jar.applyTo(headers).getOrThrow();
  jar.set("b", "2");
  jar.applyTo(headers).getOrThrow();
  assert.deepEqual(headers.getSetCookie(), ["other=1", "a=1", "b=2"]);
});

test("applyTo fails on the first invalid change, names the field and appends nothing", () => {
  const cases = [
    ["bad=name", "x", {}, "InvalidCookieName"],
    ["", "x", {}, "InvalidCookieName"],
    ["id", "\ud800", {}, "InvalidCookieValue"],
    ["id", "x", { path: "/; HttpOnly" }, "InvalidCookiePath"],
    ["id", "x", { domain: "a.org\r\nX: bad" }, "InvalidCookieDomain"],
    ["id", "x", { maxAge: Infinity }, "CookieInfinityMaxAge"],
    ["id", "x", { maxAge: 0.5 }, "InvalidCookieMaxAge"],
    ["id", "x", { expires: new Date(NaN) }, "InvalidCookieExpires"],
    ["id", "x", { sameSite: "bad" as "lax" }, "InvalidCookieSameSite"],
  ] as const;
  for (const [name, value, options, tag] of cases) {
    const jar = CookieJar.fromHeader(null);
    jar.set("good", "1");
    jar.set(name, value, options);
    const headers = new Headers();
    const result = jar.applyTo(headers);
    assertError(result);
    assert.ok(Cookies.isCookiesError(result.error));
    assert.equal(result.error._tag, "CookiesError");
    assert.equal(result.error.message, tag);
    assert.equal(result.error.reason._tag, tag);
    if (tag === "InvalidCookieValue") assert.ok(result.error.reason.cause instanceof URIError);
    assert.deepEqual(headers.getSetCookie(), []);
  }
  assert.equal(Cookies.isCookiesError(new Error()), false);
});

test("a plain-request jar can stand in for a framework CookieJar", () => {
  const jar: Cookies.CookieJar = CookieJar.fromHeader("theme=dark");
  jar.set("theme", "light", { path: "/", maxAge: 600, httpOnly: true, secure: true, sameSite: "lax" });
  assert.equal(jar.get("theme"), "light");
});

test("Cookies.CookieJar.make delegates request-scoped operations with their original receiver", () => {
  assert.equal("CookieJar" in http, false);
  const adapter = {
    values: new Map([["theme", "light"]]),
    get(name: string) { return this.values.get(name); },
    set(name: string, value: string, options: Cookies.CookieSetOptions) {
      assert.equal(options.maxAge, 600);
      this.values.set(name, value);
    },
    delete(name: string, options: { path: string }) {
      assert.equal(options.path, "/app");
      this.values.delete(name);
    },
  };
  const jar: Cookies.CookieJar = CookieJar.make(adapter);
  assert.equal(jar.get("theme"), "light");
  jar.set("theme", "dark", { path: "/app", maxAge: 600, httpOnly: true, secure: true, sameSite: "lax" });
  assert.equal(adapter.values.get("theme"), "dark");
  jar.delete("theme", { path: "/app" });
  assert.equal(jar.get("theme"), undefined);
});
