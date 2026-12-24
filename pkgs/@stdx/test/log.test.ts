import assert from "node:assert/strict";
import { afterEach, expectTypeOf, test, vi } from "vite-plus/test";
import { Logging, Logger as rootLogger, Redactable, Redacted, Result, TaggedError, isError } from "@d4ario0/stdx";
import { Logger, LogRecord, Formatter, Sink } from "@d4ario0/stdx/logging";
import * as logger from "@d4ario0/stdx/logger";
import * as redactable from "@d4ario0/stdx/redactable";
import { NodeLogContext } from "@d4ario0/stdx/node";

afterEach(() => Logger.reset());

class Account implements Redactable.Redactable {
  id: string; password: string;
  constructor(id: string, password: string) { this.id = id; this.password = password; }
  [Redactable.symbol]() { return { id: this.id }; }
}

test("one Logger module from every import path", () => {
  assert.equal(Logger, logger);
  assert.equal(rootLogger, logger);
  assert.equal(Logging.Logger, logger);
  assert.equal(Logging.Redactable, redactable);
  for (const gone of ["Filter", "Transform", "LogLevel"]) assert.equal((Logging as Record<string, unknown>)[gone], undefined);
  for (const gone of ["create", "child", "Logger"]) assert.equal((Logger as Record<string, unknown>)[gone], undefined);
});

test("make: level, fields, with, child and placeholders", () => {
  const sink = Sink.memory();
  const log = Logger.make({ level: "debug", sink, fields: { service: "billing" } });
  log.trace("hidden");
  log.debug("Saved {rows} rows in {service}", { rows: 4 });
  log.with({ requestId: "r1" }).child("invoices").child("pdf").warn("Slow", { ms: 250 });
  assert.equal(sink.records.length, 2);
  assert.equal(sink.records[0]!.message, "Saved 4 rows in billing");
  assert.deepEqual(sink.records[0]!.fields, { service: "billing", rows: 4 });
  assert.deepEqual(sink.records[1]!.category, ["invoices", "pdf"]);
  assert.deepEqual(sink.records[1]!.fields, { service: "billing", requestId: "r1", ms: 250 });
  assert.equal(log.isEnabled("trace"), false);
  assert.equal(log.isEnabled("debug"), true);
  assert.equal(Logger.make({ level: "none", sink }).isEnabled("fatal"), false);
  assert.equal(Logger.make({ sink: [] }).isEnabled("fatal"), false);
  Logger.make({ level: "all", sink }).trace("t");
  assert.equal(sink.records.at(-1)!.logLevel, "trace");
});

test("placeholders: literals, missing names, non-strings, cycles", () => {
  const sink = Sink.memory();
  const log = Logger.make({ sink });
  log.info("{{literal}} {missing} {nothing} {flag}", { nothing: null, flag: false });
  log.info('payload {"a":1} and { spaced }');
  log.info({ shape: "{rows}" }, { rows: 4 });
  log.info("{who} paid {amount} for {items}", { who: Redacted.make("alice", { label: "user" }), amount: 12n, items: ["a", "b"] });
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  log.info("{cyclic}", { cyclic });
  assert.deepEqual(sink.records.map(r => r.message), [
    "{literal} {missing} null false",
    'payload {"a":1} and { spaced }',
    { shape: "{rows}" },
    'REDACTED:user paid 12 for ["a","b"]',
    "[object Object]",
  ]);
});

test("redact masks keys and Redactable values before any sink sees them", () => {
  const sink = Sink.memory();
  const account = new Account("u1", "p1");
  const input = { user: "ada", Password: "p2", nested: { list: [{ accessToken: "t1", id: 7 }] }, account };
  Logger.make({ sink, redact: ["password", /token$/i] }).info("login", input);
  assert.deepEqual(sink.records[0]!.fields, {
    user: "ada", Password: "[Redacted]", nested: { list: [{ accessToken: "[Redacted]", id: 7 }] }, account: { id: "u1" },
  });
  assert.equal(input.Password, "p2", "the caller's object is not changed");
  assert.equal(account.password, "p1");
  Logger.make({ sink }).info({ secret: account });
  assert.deepEqual(sink.records[1]!.message, { secret: { id: "u1" } });
  const g = Logger.make({ sink, redact: [/secret/gi] });
  for (let i = 0; i < 3; i++) g.info("m", { secret: i });
  assert.deepEqual(sink.records.slice(2).map(r => r.fields.secret), ["[Redacted]", "[Redacted]", "[Redacted]"]);
});

test("an error field keeps its stack in every format", () => {
  const sink = Sink.memory();
  Logger.make({ sink }).error("Upload failed", { error: new Error("disk full", { cause: new Error("quota") }) });
  const text = Formatter.json(sink.records[0]!);
  assert.match(text, /"error":\{"name":"Error","message":"disk full","stack":"Error: disk full/);
  assert.match(text, /"cause":\{"name":"Error","message":"quota"/);
});

class Unauthorized extends TaggedError("Unauthorized")<{ token: string; message: string }> {}
class NotFound extends TaggedError("NotFound")<{ id: string; cause: unknown; message: string }> {}
const lookupFailure = () => new NotFound({ id: "u1", message: "no user", cause: new Unauthorized({ token: "t-1", message: "expired" }) });

test("a tagged error keeps its tag, payload and cause chain, redacted", () => {
  const sink = Sink.memory();
  const error = lookupFailure();
  Logger.make({ sink, redact: ["token"] }).warn("lookup failed", { error });
  const logged = sink.records[0]!.fields.error as NotFound;
  assert.ok(isError(logged) && NotFound.is(logged), "the redacted copy is still a NotFound");
  assert.equal(logged.stack, error.stack);
  assert.equal((error.cause as Unauthorized).token, "t-1", "the caller's error is not changed");
  const json = JSON.parse(Formatter.json(sink.records[0]!));
  assert.deepEqual({ ...json.error, stack: undefined, cause: { ...json.error.cause, stack: undefined } }, {
    name: "NotFound", message: "no user", _tag: "NotFound", id: "u1", stack: undefined,
    cause: { name: "Unauthorized", message: "expired", _tag: "Unauthorized", token: "[Redacted]", stack: undefined },
  });
  const text = Formatter.pretty({ colors: false })(sink.records[0]!);
  assert.match(text, /^ {4}NotFound: no user \{"id":"u1"\}\n/m);
  assert.match(text, /^ {4}Caused by: Unauthorized: expired \{"token":"\[Redacted\]"\}\n/m);
  assert.doesNotMatch(text, /t-1/);
  const bare = Formatter.pretty({ colors: false })(LogRecord.make({ logLevel: "warn", message: "m", fields: { error: new NotFound({ id: "u2", message: "", cause: undefined }) } }));
  assert.match(bare, /^ {4}NotFound \{"id":"u2"\}\n/m);
});

test("a Result logs what it holds", () => {
  const sink = Sink.memory();
  Logger.make({ sink }).info("outcomes", { ok: Result.ok(42), failed: Result.error(new Unauthorized({ token: "x", message: "expired" })) });
  const json = JSON.parse(Formatter.json(sink.records[0]!));
  assert.deepEqual(json.ok, { ok: true, value: 42 });
  assert.equal(json.failed.ok, false);
  assert.equal(json.failed.error._tag, "Unauthorized");
});

test("failure logs a tapError failure and keeps the result", async () => {
  const sink = Sink.memory();
  const log = Logger.make({ level: "debug", sink }).with({ requestId: "r1" });
  const failed: Result<number, NotFound> = Result.error(lookupFailure());
  const same = failed.tapError(log.failure("Lookup failed"));
  expectTypeOf(same).toEqualTypeOf<Result<number, NotFound>>();
  assert.equal(same, failed);
  const asyncFailed = await Result.fromAsync(Promise.resolve(failed)).tapError(log.failure("Lookup failed", "error"));
  assert.equal(asyncFailed.error, failed.error);
  Result.ok(1).tapError(log.failure("never"));
  assert.deepEqual(sink.records.map(r => [r.logLevel, r.message, r.fields.requestId, r.fields.error]), [
    ["warn", "Lookup failed", "r1", failed.error],
    ["error", "Lookup failed", "r1", failed.error],
  ]);
  Logger.configure({ sink });
  Result.error("offline").tapError(rootLogger.failure("Sync failed"));
  assert.deepEqual(sink.records.at(-1)!.fields, { error: "offline" });
});

test("configure drives the module functions; get is silent until configured and follows changes", () => {
  const writes: string[] = [];
  const console = { log: (line: unknown) => writes.push(String(line)) };
  const spy = vi.spyOn(globalThis.console, "info").mockImplementation(line => writes.push(String(line)));
  try {
    const billing = Logger.get("billing");
    billing.error("before configure");
    assert.equal(billing.isEnabled("fatal"), false);
    assert.deepEqual(writes, [], "a named logger writes nothing until the application configures");

    Logger.info("Default {n}", { n: 1 });
    assert.match(writes[0]!, /\[INFO\] Default 1 \{"n":1\}$/);

    Logger.configure({ format: "json", level: "warn" });
    Logger.info("below");
    billing.child("invoices").warn("Slow {ms}", { ms: 3 });
    assert.equal(writes.length, 1, "Info is below Warn");
    void console;
  } finally {
    spy.mockRestore();
  }
  const sink = Sink.memory();
  const billing = Logger.get("billing");
  Logger.configure({ sink, level: "debug", fields: { service: "app" } });
  billing.with({ id: 1 }).debug("followed");
  Logger.with({ requestId: "r1" }).info("root");
  assert.deepEqual(sink.records.map(r => [r.category, r.message, r.fields]), [
    [["billing"], "followed", { service: "app", id: 1 }],
    [[], "root", { service: "app", requestId: "r1" }],
  ]);
  Logger.reset();
  billing.error("after reset");
  assert.equal(sink.records.length, 2);
});

test("json and logfmt formats", () => {
  const lines: string[] = [];
  const spy = vi.spyOn(globalThis.console, "warn").mockImplementation(line => lines.push(String(line)));
  try {
    Logger.configure({ format: "json" });
    Logger.warn("Slow", { ms: 5 });
    Logger.configure({ format: "logfmt" });
    Logger.warn("Slow", { ms: 5 });
  } finally {
    spy.mockRestore();
  }
  assert.equal(JSON.parse(lines[0]!).ms, 5);
  assert.match(lines[1]!, /level=WARN message=Slow ms=5$/);
});

test("logging never throws and reports each broken source once", async () => {
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const memory = Logging.Sink.memory();
    const broken = () => { throw Object.assign(new Error("no"), { password: "p1" }); };
    const log = Logger.make({ sink: [broken, Logging.Sink.combine(broken, memory)] });
    log.warn("x");
    log.warn("y");
    assert.deepEqual(memory.records.map(r => r.message), ["x", "y"]);
    assert.equal(spy.mock.calls.length, 1);
    assert.match(String(spy.mock.calls[0]), /A sink failed[^]*no/);
    assert.doesNotMatch(String(spy.mock.calls[0]), /p1/);

    Logger.make({ sink: async () => { throw new Error("async"); } }).info("x");
    await new Promise(resolve => setTimeout(resolve));
    assert.equal(spy.mock.calls.length, 2);

    Logger.make({ sink: memory, context: () => { throw new Error("ctx"); } }).info("kept", { id: 1 });
    assert.deepEqual(memory.records.at(-1)?.fields, { id: 1 });

    const hostile = new Proxy({}, { ownKeys() { throw new Error("trap"); } });
    Logger.make({ sink: memory, redact: ["password"] }).info("in {password}", { hostile, password: "p1" });
    assert.equal(memory.records.at(-1)?.message, "in {password}");
    assert.deepEqual(memory.records.at(-1)?.fields, {});
  } finally {
    spy.mockRestore();
  }
});

test("Redactable values are replaced in every formatter and fail closed", () => {
  const account = new Account("u1", "hunter2");
  const record = LogRecord.make({
    message: "signed in", logLevel: "info",
    fields: { account, list: [account], nested: { deep: { account } } },
    cause: new Error("failed", { cause: account }),
  });
  for (const text of [Formatter.json(record), Formatter.logFmt(record), Formatter.simple(record), Formatter.pretty()(record)])
    assert.ok(!text.includes("hunter2"), text);
  assert.ok(!JSON.stringify(Formatter.browserArgs(record)).includes("hunter2"));
  const plain = { untouched: true };
  assert.equal(Formatter.browserArgs(LogRecord.make({ message: plain, logLevel: "info" }))[1], plain);
  class Throws { password = "p1"; [Redactable.symbol](): unknown { throw new Error("boom"); } }
  class Endless { password = "p2"; [Redactable.symbol](): unknown { return this; } }
  class Cycle { password = "p3"; [Redactable.symbol](): unknown { return { again: this }; } }
  for (const value of [new Throws(), new Endless(), new Cycle()])
    assert.ok(!/p[123]/.test(Formatter.json(LogRecord.make({ message: value, logLevel: "info" }))));
  assert.equal(Redactable.resolve(new Throws()), "[Redacted]");
  assert.equal(Redactable.resolve(Redacted.make("sk-1", { label: "api" })), "REDACTED:api");
});

test("NodeLogContext scopes fields to a call and everything it awaits", async () => {
  const sink = Logging.Sink.memory();
  const log = Logger.make({ sink, fields: { service: "api", requestId: "none" }, context: NodeLogContext.current });
  const handle = (id: string, wait: number) => NodeLogContext.run({ requestId: id }, async () => {
    await new Promise(resolve => setTimeout(resolve, wait));
    log.info("loaded");
    NodeLogContext.run({ step: "save", phase: 2 }, () => log.with({ step: "bound" }).info("saved", { extra: 1 }));
  });
  log.info("outside");
  await Promise.all([handle("r1", 20), handle("r2", 5)]);
  assert.equal(NodeLogContext.current(), undefined);
  assert.deepEqual(sink.records.map(r => r.fields), [
    { service: "api", requestId: "none" },
    { service: "api", requestId: "r2" },
    { service: "api", requestId: "r2", step: "bound", phase: 2, extra: 1 },
    { service: "api", requestId: "r1" },
    { service: "api", requestId: "r1", step: "bound", phase: 2, extra: 1 },
  ]);
});
