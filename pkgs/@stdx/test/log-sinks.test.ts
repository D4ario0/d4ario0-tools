import { assertError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { test, vi } from "vite-plus/test";
import { Result, isPanic } from "@d4ario0/stdx";
import { Logger, Formatter, LogRecord, Sink } from "@d4ario0/stdx/logging";
import * as formatters from "@d4ario0/stdx/formatter";
import * as records from "@d4ario0/stdx/log-record";
import * as sinks from "@d4ario0/stdx/sink";

test("public modules and standalone record formatting", () => {
  assert.equal(Formatter, formatters);
  assert.equal(LogRecord, records);
  assert.equal(Sink, sinks);
  const category = ["db"];
  const fields = { id: 1 };
  const record = LogRecord.make({ logLevel: "warn", message: "slow", date: new Date(0), category, fields });
  category.push("ignored");
  fields.id = 2;
  assert.equal(Formatter.pretty({ formatDate: () => "now" })(record), 'now [WARN] [db] slow {"id":1}');
  assert.equal(JSON.parse(Formatter.json(record)).timestamp, "1970-01-01T00:00:00.000Z");
  assert.match(Formatter.logFmt(record), /category=db/);
  assert.equal(Formatter.structured(record).id, 1);
});

test("fields sit next to the reserved keys and are renamed when they clash", () => {
  const record = LogRecord.make({
    logLevel: "info", message: "m", date: new Date(0), category: ["db"],
    fields: { rows: 4, level: "x", message: "y", timestamp: 1, category: "c", cause: "z", ["__proto__"]: "p" },
  });
  const data = Formatter.structured(record);
  assert.equal(data.level, "INFO");
  assert.equal(data.message, "m");
  assert.deepEqual(data.category, ["db"]);
  assert.equal(data.rows, 4);
  assert.equal(data["fields.level"], "x");
  assert.equal(data["fields.category"], "c");
  assert.equal(Object.getPrototypeOf(data), Object.prototype);
  assert.match(Formatter.pretty({ formatDate: () => "T" })(record), /"__proto__":"p"/);
  assert.equal(Formatter.logFmt(record),
    'timestamp=1970-01-01T00:00:00.000Z level=INFO category=db message=m rows=4 fields.level=x fields.message=y fields.timestamp=1 fields.category=c fields.cause=z __proto__=p');
});

test("combine and filter route one record to several sinks", () => {
  const all = Sink.memory();
  const errors = Sink.memory();
  const lines: string[] = [];
  const output = Sink.write(record => record.message, value => lines.push(String(value)));
  const app = Logger.make({ sink: Sink.combine(all, Sink.filter(Sink.combine(errors, output), record => record.logLevel === "error")) });
  app.info("start");
  app.error("timeout");
  assert.deepEqual(all.records.map(record => record.message), ["start", "timeout"]);
  assert.equal(errors.records[0], all.records[1], "one record per event, shared by reference");
  assert.deepEqual(lines, ["timeout"]);
});

test("console routing preserves the receiver and filtering skips rendering", () => {
  const calls: unknown[] = [];
  const target = {
    log(value: unknown) { calls.push(value); },
    error(value: unknown) { assert.equal(this, target); calls.push(value); },
  };
  let renders = 0;
  const output = Sink.console({ console: target, formatter: record => {
    renders++;
    return record.logLevel;
  } });
  const app = Logger.make({ sink: Sink.filter(output, record => record.logLevel !== "info") });
  app.info("ignored");
  app.warn("fallback");
  app.fatal("error");
  assert.deepEqual(calls, ["warn", "fatal"]);
  assert.equal(renders, 2);
});

test("empty sinks disable output", () => {
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  Logger.make({ sink: [] }).info("silent");
  assert.equal(info.mock.calls.length, 0);
  Logger.make().info("default");
  assert.equal(info.mock.calls.length, 1);
  info.mockRestore();
});

test("batched sinks deliver formatted values and preserve write errors through close", async () => {
  const lines: string[] = [];
  const sink = Sink.batched(Formatter.json, {
    async flush(values) {
      lines.push(...values);
      return Result.error("disk");
    },
  }).getOrThrow();
  const app = Logger.make({ sink });
  app.info("one");
  app.info("two");
  assertError(await sink.flush());
  const result = await sink.close();
  assertError(result, "disk");
  assert.deepEqual(lines.map(line => JSON.parse(line).message), ["one", "two"]);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  app.info("closed");
  app.info("closed again");
  assert.equal(error.mock.calls.length, 1);
  error.mockRestore();
});

test("a failed batch does not stop later ones and the first failure is kept", async () => {
  const lines: unknown[] = [];
  let calls = 0;
  const sink = Sink.batched<unknown, string>(record => record.message, {
    flush(values) {
      calls++;
      if (calls === 1) return Result.error("disk full");
      if (calls === 2) throw new Error("bug");
      lines.push(...values);
      return Result.ok();
    },
  }).getOrThrow();
  const app = Logger.make({ sink });
  for (const message of ["one", "two", "three"]) {
    app.info(message);
    assertError(await sink.flush(), "disk full");
  }
  assert.deepEqual(lines, ["three"]);
  assertError(await sink.close(), "disk full");
});

test("a flush callback that throws rejects with Panic and later batches are still written", async () => {
  const lines: unknown[] = [];
  let broken = true;
  const sink = Sink.batched(record => record.message, {
    flush(values) {
      if (broken) throw new Error("bug");
      lines.push(...values);
    },
  }).getOrThrow();
  const app = Logger.make({ sink });
  app.info("one");
  await assert.rejects(sink.flush(), isPanic);
  broken = false;
  app.info("two");
  await assert.rejects(sink.close(), isPanic);
  assert.deepEqual(lines, ["two"]);
});

test("pretty prints errors below the line and colors levels on a terminal", () => {
  const format = Formatter.pretty({ colors: false, formatDate: () => "T" });
  const error = new Error("disk full");
  const text = format(LogRecord.make({ message: "Upload failed", logLevel: "error", fields: { file: "a.png", error } }));
  const [line, ...rest] = text.split("\n");
  assert.equal(line, 'T [ERROR] Upload failed {"file":"a.png"}');
  assert.equal(rest[0], "    Error: disk full");
  assert.ok(rest.length > 1 && rest.every(l => l.startsWith("    ")));
  assert.equal(format(LogRecord.make({ message: "m", logLevel: "info", cause: error })).split("\n")[1], "    Error: disk full");

  const proc = globalThis.process as unknown as { stdout: { isTTY?: boolean }; env: Record<string, string | undefined> };
  const tty = proc.stdout.isTTY, noColor = proc.env.NO_COLOR;
  try {
    proc.stdout.isTTY = true;
    delete proc.env.NO_COLOR;
    assert.match(Formatter.pretty({ formatDate: () => "T" })(LogRecord.make({ message: "m", logLevel: "warn" })), /^T \[\x1b\[33mWARN\x1b\[0m\] m$/);
    proc.env.NO_COLOR = "1";
    assert.equal(Formatter.pretty({ formatDate: () => "T" })(LogRecord.make({ message: "m", logLevel: "warn" })), "T [WARN] m");
    proc.stdout.isTTY = false;
    delete proc.env.NO_COLOR;
    assert.equal(Formatter.pretty({ formatDate: () => "T" })(LogRecord.make({ message: "m", logLevel: "warn" })), "T [WARN] m");
  } finally {
    proc.stdout.isTTY = tty;
    if (noColor === undefined) delete proc.env.NO_COLOR; else proc.env.NO_COLOR = noColor;
  }
});
