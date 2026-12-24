import assert from "node:assert/strict";
import { test, vi } from "vite-plus/test";
import { Console as root, Result, isPanic } from "@d4ario0/stdx";
import * as Console from "@d4ario0/stdx/console";

test("console scopes preserve receivers, nesting, results and cleanup on defects", async () => {
  const calls: string[] = [];
  const target = {
    ...console,
    groupCollapsed(label: string) { assert.equal(this, target); calls.push(label); },
    groupEnd() { calls.push("end"); },
    time(label?: string) { calls.push("start " + label); },
    timeEnd(label?: string) { calls.push("stop " + label); },
    log(value: string) { calls.push(value); },
  };
  const c = Console.make(target);
  const result = c.withGroup(() => c.withTime(async () => {
    await Promise.resolve();
    c.log("task");
    return 7;
  }, "timer"), { label: "group", collapsed: true });
  assert.deepEqual(calls, ["group", "start timer"]);
  assert.equal(await result, 7);
  assert.deepEqual(calls, ["group", "start timer", "task", "stop timer", "end"]);
  assert.equal(c.consoleWith(v => v), target);
  assert.equal(c.withTime(() => 4, "sync"), 4);
  const cause = Error("failure");
  const panic = (e: unknown) => isPanic(e) && e.cause === cause;
  assert.throws(() => c.withTime(() => { throw cause; }, "sync"), panic);
  await assert.rejects(c.withGroup(async () => { throw cause; }, { collapsed: true, label: "failure" }), panic);
  assert.deepEqual(calls.slice(-4), ["start sync", "stop sync", "failure", "end"]);
});

test("reusable console scopes", t => {
  assert.equal(root, Console);
  t.onTestFinished(() => { vi.restoreAllMocks(); });
  const counts: string[] = [];
  for (const key of ["group", "groupEnd", "time", "timeEnd"] as const) {
    vi.spyOn(globalThis.console, key).mockImplementation(() => { counts.push(key); });
  }
  const measure = Console.withTime("task");
  const grouped = Console.withGroup({ label: "work" });
  assert.equal(grouped(() => measure(() => 42)), 42);
  assert.deepEqual(counts, ["group", "time", "timeEnd", "groupEnd"]);
});

test("minimal targets preserve output and skip unpaired scopes", () => {
  const calls: unknown[][] = [];
  const target = {
    log(...args: unknown[]) { assert.equal(this, target); calls.push(args); },
    group() { calls.push(["unexpected group"]); },
    timeEnd() { calls.push(["unexpected timeEnd"]); },
  };
  const c = Console.make(target);
  c.warn("warning", 1);
  c.assert(true);
  c.assert(false, "missing");
  c.table([1, 2]);
  c.count();
  const failure = Result.error("missing");
  assert.equal(c.withGroup(() => c.withTime(() => failure)), failure);
  assert.deepEqual(calls, [["warning", 1], ["Assertion failed", "missing"], [[1, 2]]]);
});

test("async results stay chainable and close groups before the next step", async () => {
  const calls: string[] = [];
  const c = Console.make({
    log() {},
    group() { calls.push("start"); },
    groupEnd() { calls.push("end"); },
  });
  const task = c.withGroup(() => Result.ok(2).mapAsync(async n => n + 1), { collapsed: true });
  assert.deepEqual(calls, ["start"]);
  const result = await task.map(n => { calls.push("map"); return n * 2; });
  assert.deepEqual(result, Result.ok(6));
  assert.deepEqual(calls, ["start", "end", "map"]);
  const failure = Result.error("missing");
  assert.equal(await c.withGroup(() => Result.ok(2).mapAsync(async () => failure)), failure);
  assert.deepEqual(calls.slice(-2), ["start", "end"]);
});
