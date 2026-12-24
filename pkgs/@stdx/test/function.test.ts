import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { Arr, Num, flow, pipe, isPanic } from "@d4ario0/stdx";
import * as direct from "@d4ario0/stdx/function";

test("pipe passes each result directly to the next step", () => {
  assert.equal(pipe, direct.pipe);
  const data = { name: " Ada " };
  assert.equal(pipe(data), data);
  const length: number = pipe(data, x => x.name, s => s.trim(), s => s.length);
  assert.equal(length, 3);
  const parseQuantity = flow((text: string) => text.trim(), Num.parseInteger);
  const parsed = pipe(
    [" 12", "3", "0"],
    cells => Arr.traverse(cells, parseQuantity),
    result => result.map(Num.sum),
  );
  assert.equal(parsed.getOrThrow(), 15);
});

test("flow defers work and preserves the first function's arguments", () => {
  assert.equal(flow, direct.flow);
  let calls = 0;
  const label = flow(
    (prefix: string, id: number) => { calls++; return { prefix, id }; },
    x => x.prefix + x.id,
    s => s.toUpperCase(),
  );
  assert.equal(calls, 0);
  const value: string = label("a", 1);
  assert.equal(value, "A1");
  assert.equal(label("b", 2), "B2");
  assert.equal(calls, 2);
  assert.equal(flow(() => 42)(), 42);
});

test("composition wraps synchronous defects in Panic", () => {
  const fail = () => { throw new Error("defect"); };
  assert.throws(() => pipe(1, fail), isPanic);
  assert.throws(flow(fail), isPanic);
  assert.throws(flow(() => 1, fail), isPanic);
});

// @ts-expect-error A string cannot be passed to a numeric step.
flow((n: number) => String(n), (n: number) => n + 1);
// @ts-expect-error The second step must accept the first step's output.
pipe(1, String, (n: number) => n + 1);
