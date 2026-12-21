import { expect, expectTypeOf, test, vi } from "vite-plus/test";
import { AsyncResult, Result, Service } from "@d4ario0/stdx";
import { Service as Direct } from "@d4ario0/stdx/Service";

class Users extends Service<{
  lookup: (id: number) => Result<string, "missing">;
  prefix: string;
}> {
  private label(name: string) {
    return this.deps.prefix + name;
  }

  find(id: number) {
    return this.gen(function* () {
      const name = yield* this.deps.lookup(id);
      return this.label(name);
    });
  }

  load(id: number) {
    return this.gen(async function* () {
      await Promise.resolve();
      return yield* this.find(id);
    });
  }

  safe(id: number) {
    return this.genCatching(function* () {
      return yield* this.find(id);
    });
  }

  mapped(id: number) {
    return this.genCatching(
      async function* () {
        return yield* this.load(id);
      },
      () => "offline" as const,
    );
  }
}

test("make infers the subclass and its dependency types", () => {
  const users = Users.make({ prefix: "#", lookup: (id) => Result.ok(id.toFixed()) });
  expectTypeOf(users).toEqualTypeOf<Users>();
  expect(users).toBeInstanceOf(Users);
  expect(users.find(42).getOrThrow()).toBe("#42");
});

test("instances bind their own dependencies in sync and async generators", async () => {
  expect(Service).toBe(Direct);
  const lookup = vi.fn(() => Result.ok("Ada"));
  const a = new Users({ lookup, prefix: "Hello " });
  const b = new Users({ lookup, prefix: "Hi " });
  expectTypeOf(a.find(1)).toEqualTypeOf<Result<string, "missing">>();
  expectTypeOf(b.load(2)).toEqualTypeOf<AsyncResult<string, "missing">>();
  expect(a.find(1).getOrThrow()).toBe("Hello Ada");
  expect((await b.load(2)).getOrThrow()).toBe("Hi Ada");
});

test("expected failures short-circuit and genCatching maps only defects", async () => {
  const users = new Users({
    prefix: "",
    lookup(id) {
      if (id === 0) throw new Error("unavailable");
      return Result.error("missing");
    },
  });
  expectTypeOf(users.safe(1)).toEqualTypeOf<Result<string, "missing" | Error>>();
  expectTypeOf(users.mapped(1)).toEqualTypeOf<AsyncResult<string, "missing" | "offline">>();
  expect(users.safe(0).errorOrNull()).toBeInstanceOf(Error);
  expect((await users.mapped(1)).errorOrNull()).toBe("missing");
  expect((await users.mapped(0)).errorOrNull()).toBe("offline");
});

if (false) {
  // @ts-expect-error The factory requires the same dependencies as the constructor.
  Users.make({ prefix: "" });
  // @ts-expect-error The lookup dependency is required.
  new Users({ prefix: "" });
  const users = new Users({ lookup: () => Result.ok("Ada"), prefix: "" });
  // @ts-expect-error Dependencies are protected.
  users.deps;
  // @ts-expect-error Generator helpers are protected.
  users.gen;
}

test("service generators wrap non-Error exceptions with their cause", async () => {
  class Broken extends Service<{ cause: string }> {
    run() {
      return this.genCatching(async function* () {
        throw this.deps.cause;
      });
    }
  }
  const result = await Broken.make({ cause: "offline" }).run();
  expect(result.errorOrNull()).toBeInstanceOf(Error);
  expect(result.errorOrNull()?.cause).toBe("offline");
});
