import { expect, expectTypeOf, it } from "vite-plus/test";
import { AsyncResult, Result } from "@d4ario0/stdx/Result";
import { assertError, assertOk, unwrap, unwrapError } from "@d4ario0/stdx/Testing";

const lookup = (found: boolean): Result<{ id: number }, "missing"> =>
  found ? Result.ok({ id: 1 }) : Result.error("missing");

it("narrows both outcomes and compares payloads", () => {
  const found = lookup(true);
  const missing = lookup(false);
  assertOk(found, { id: 1 });
  assertError(missing, "missing");
  expectTypeOf(found.value).toEqualTypeOf<{ id: number }>();
  expectTypeOf(missing.error).toEqualTypeOf<"missing">();
  expect(() => assertOk(found, { id: 2 })).toThrow();
  expect(() => assertError(Result.error(new Error("a")), new Error("b"))).toThrow();
});

it("distinguishes omitted expectations from explicit undefined", () => {
  assertOk(Result.ok(), undefined);
  assertOk(lookup(true));
  expect(() => assertOk(lookup(true), undefined)).toThrow();
});

it("extracts typed payloads and reports unexpected outcomes", async () => {
  expectTypeOf(unwrap(lookup(true))).toEqualTypeOf<{ id: number }>();
  expectTypeOf(unwrapError(lookup(false))).toEqualTypeOf<"missing">();
  expect(unwrap(await AsyncResult.ok(0))).toBe(0);
  expect(unwrapError(await AsyncResult.error("missing"))).toBe("missing");
  expect(() => unwrap(lookup(false))).toThrow(/Expected Ok.*missing/);
  expect(() => unwrapError(lookup(true))).toThrow(/Expected Error.*"id":1/);
});
