import { expect, expectTypeOf, it, vi } from "vite-plus/test";
import { runInNewContext } from "node:vm";
import { isError, Panic, TaggedError } from "@d4ario0/stdx";
import * as TaggedErrors from "@d4ario0/stdx/Data/TaggedErrors";

class Boom extends TaggedError("Boom")<{ message: string }> {}

it("is reachable from the root and its subpath", () => {
  expect(TaggedErrors.isError).toBe(isError);
});

it("accepts native, subclassed and cross-realm errors", () => {
  for (const value of [new Error("x"), new TypeError("x"), new Boom({ message: "x" }), new Panic("x", undefined)]) {
    expect(isError(value)).toBe(true);
  }
  const foreign: unknown = runInNewContext("new RangeError('other realm')");
  expect(foreign instanceof Error).toBe(false);
  expect(isError(foreign)).toBe(true);
  const unknownValue: unknown = new Error("x");
  if (isError(unknownValue)) expectTypeOf(unknownValue).toEqualTypeOf<Error>();
});

it("rejects look-alikes", () => {
  for (const value of [{ name: "Error", message: "x" }, "Error", null, undefined, 1]) {
    expect(isError(value)).toBe(false);
  }
});

it("falls back to instanceof plus the Error tag without Error.isError", async () => {
  const native = (Error as { isError?: unknown }).isError;
  vi.resetModules();
  delete (Error as { isError?: unknown }).isError;
  try {
    const { isError: fallback } = await import("../src/Data/TaggedErrors.ts");
    expect(fallback).not.toBe(isError);
    expect(fallback(new TypeError("x"))).toBe(true);
    expect(fallback(runInNewContext("new Error('other realm')"))).toBe(true);
    expect(fallback({ message: "x" })).toBe(false);
  } finally {
    (Error as { isError?: unknown }).isError = native;
  }
});
