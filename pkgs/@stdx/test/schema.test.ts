import { expect, expectTypeOf, it, vi } from "vite-plus/test";
import * as v from "valibot";
import * as z from "zod";
import { AsyncResult, Panic, Result, Schema } from "@d4ario0/stdx";
import { parse } from "@d4ario0/stdx/schema";

function standard(validate: Schema.StandardSchemaV1["~standard"]["validate"]): Schema.StandardSchemaV1 {
  return { "~standard": { version: 1, vendor: "test", validate } };
}

it("infers input and transformed output through Standard Schema", async () => {
  const length = z.string().transform(text => text.length);
  expectTypeOf<Schema.InferInput<typeof length>>().toEqualTypeOf<string>();
  expectTypeOf<Schema.InferOutput<typeof length>>().toEqualTypeOf<number>();
  const result = parse(length, "hello");
  expectTypeOf(result).toEqualTypeOf<Result<number, Schema.SchemaError | Schema.AsyncSchemaError | Schema.ValidatorError>>();
  expect(result.value).toBe(5);
  const pending = Schema.parseAsync(length, "hello");
  expectTypeOf(pending).toEqualTypeOf<AsyncResult<number, Schema.SchemaError | Schema.ValidatorError>>();
  expect(pending).toBeInstanceOf(AsyncResult);
  expect((await pending.map(n => n * 2)).value).toBe(10);
  const invalid = parse(length, 5);
  expect(invalid.error).toBeInstanceOf(Schema.SchemaError);
});

it("validates Valibot objects and formats nested paths", () => {
  const users = v.array(v.object({ name: v.string() }));
  expect(parse(users, [{ name: "Ada" }]).value).toEqual([{ name: "Ada" }]);
  expect(parse(users, [{ name: 123 }]).error?.message).toMatch(/^0\.name: /);
});

it("keeps the original issues and forwards options in both modes", async () => {
  const issues = [
    { path: ["items", { key: 1 }, "name"], message: "required" },
    { message: "invalid" },
  ];
  const validate = vi.fn(() => ({ issues }));
  const schema = standard(validate);
  const options = { libraryOptions: { strict: true } };
  for (const result of [parse(schema, null, options), await Schema.parseAsync(schema, null, options)]) {
    if (!Schema.SchemaError.is(result.error)) throw new Error("Expected validation issues");
    expect(result.error.issues).toBe(issues);
    expect(result.error.message).toBe("items.1.name: required; invalid");
  }
  expect(validate).toHaveBeenCalledTimes(2);
  expect(validate).toHaveBeenNthCalledWith(1, null, options);
  expect(validate).toHaveBeenNthCalledWith(2, null, options);
});

it("reports async validation in parse and awaits it in parseAsync", async () => {
  const schema = z.string().refine(async value => value.length > 2);
  expect(parse(schema, "abcd").error).toBeInstanceOf(Schema.AsyncSchemaError);
  expect((await Schema.parseAsync(schema, "abcd")).value).toBe("abcd");
  expect((await Schema.parseAsync(schema, "a")).error).toBeInstanceOf(Schema.SchemaError);
});

it("short-circuits generators and delegates async validation", async () => {
  const result = Result.gen(function* () {
    const a = yield* parse(z.number(), 1);
    const b = yield* parse(z.number(), "x");
    return a + b;
  });
  expect(result.error).toBeInstanceOf(Schema.SchemaError);
  const total = await Result.gen(function* () {
    const a = yield* Schema.parseAsync(z.number(), 1);
    return a + 1;
  });
  expect(total.value).toBe(2);
});

it("returns validator throws and rejections as failures with the original cause", async () => {
  for (const cause of [new Error("bug"), new Panic("panic", 1), "failed", undefined]) {
    const throwing = standard(() => { throw cause; });
    const rejecting = standard(async () => { throw cause; });
    for (const result of [
      parse(throwing, 1),
      await Schema.parseAsync(throwing, 1),
      await Schema.parseAsync(rejecting, 1),
    ]) {
      expect(result.ok).toBe(false);
      expect(result.error).toBeInstanceOf(Schema.ValidatorError);
      expect(result.error?.cause).toBe(cause);
    }
  }
});

it("observes late rejections discarded by synchronous parsing", async () => {
  const schema = standard(async () => {
    await Promise.resolve();
    throw new Error("late");
  });
  expect(parse(schema, 1).error).toBeInstanceOf(Schema.AsyncSchemaError);
  // Let the runner detect an unhandled rejection before the test finishes.
  await new Promise<void>(resolve => setImmediate(resolve));
});

it("short-circuits generators with a returned validator failure", async () => {
  const cause = new Error("validator failed");
  const schema = standard(async () => { throw cause; });
  const result = await Result.gen(function* () {
    yield* Schema.parseAsync(schema, 1);
    return "unreachable";
  });
  expect(result.error).toBeInstanceOf(Schema.ValidatorError);
  expect(result.error?.cause).toBe(cause);
});

it("repackages Zod safeParse issues with vendor metadata intact", async () => {
  const schema = z.object({ scores: z.array(z.number().min(1)) });
  const input = { scores: [0, "invalid"] };
  const native = schema.safeParse(input);
  if (native.success) throw new Error("Expected Zod validation issues");

  for (const result of [parse(schema, input), await Schema.parseAsync(schema, input)]) {
    if (!Schema.SchemaError.is(result.error)) throw new Error("Expected SchemaError");
    expect(result.error.issues).toStrictEqual(native.error.issues);
  }
});

it("repackages Valibot safeParse issues with vendor metadata intact", async () => {
  const schema = v.object({ scores: v.array(v.number()) });
  const input = { scores: ["invalid"] };
  const native = v.safeParse(schema, input);
  if (native.success) throw new Error("Expected Valibot validation issues");

  for (const result of [parse(schema, input), await Schema.parseAsync(schema, input)]) {
    if (!Schema.SchemaError.is(result.error)) throw new Error("Expected SchemaError");
    expect(result.error.issues).toStrictEqual(native.issues);
  }
});
