import { expect, expectTypeOf, it } from "vite-plus/test";
import { Data, Equals, Hash, Panic, Result, TaggedError } from "@d4ario0/stdx";
import { match } from "../src/_internal/match.ts";

class User extends Data.Class<{ id: number; roles?: readonly string[] }> {}
class Admin extends User {}
class Added extends Data.TaggedClass("Added")<{ user: User }> {}
class Cleared extends Data.TaggedClass("Cleared") {}
class Invalid extends Data.Error<{ message: string; cause: unknown }> {}
class Missing extends Data.TaggedError("Missing")<{ id: number }> {}

const user = new User({ id: 1, roles: ["reader"] });
const added = new Added({ user });

it("compares and hashes nested values independently of key order", () => {
  const copy = new User({ roles: ["reader"], id: 1 });
  expect(Equals.equals(user, copy)).toBe(true);
  expect(Equals.equals(added, new Added({ user: copy }))).toBe(true);
  expect(Hash.hash(added)).toBe(Hash.hash(new Added({ user: copy })));
  expect(Equals.equals(user, new Admin(user))).toBe(false);
  expect(Equals.equals(user, { ...user })).toBe(false);
  expect(Equals.equals(user, new User({ id: 1, roles: ["writer"] }))).toBe(false);
  expect(Equals.isEqual(user)).toBe(true);
  expect(Hash.isHash(user)).toBe(true);
});

it("protects the payload and tag and checks class identity", () => {
  expect(Reflect.set(user, "id", 2)).toBe(false);
  expect(Reflect.set(added, "_tag", "Other")).toBe(false);
  expect(Added.is(added)).toBe(true);
  expect(Added.is(new Cleared())).toBe(false);
  expect(User.is({ ...user })).toBe(false);
  expect(JSON.parse(JSON.stringify(added))).toEqual({ user, _tag: "Added" });
  expect(Symbol.iterator in added).toBe(false);
  const value: unknown = user;
  if (!User.is(value)) throw new Error("guard failed");
  expectTypeOf(value).toEqualTypeOf<User>();
});

it("shares exhaustive matching with tagged errors", () => {
  function describe(event: Added | Cleared) {
    return event.match({ Added: e => e.user.id, Cleared: () => "empty" });
  }
  expectTypeOf(describe).returns.toEqualTypeOf<number | string>();
  expect(describe(added)).toBe(1);
  expect(describe(new Cleared())).toBe("empty");
  expect(match(added, { Added: e => e.user })).toBe(user);
  expect(() => added.match({ Added: () => { throw new Error(); } })).toThrow(Panic);
});

it("preserves native errors and delegates to Result.gen", () => {
  const cause = new Error("details");
  const failure = new Invalid({ message: "invalid", cause });
  expect(failure).toBeInstanceOf(Error);
  expect(failure.name).toBe("Invalid");
  expect(failure.cause).toBe(cause);
  expect(failure.toJSON().cause).toMatchObject({ message: "details" });
  expect(Invalid.is(failure)).toBe(true);
  expect(TaggedError.is(failure)).toBe(false);
  expect(Data.TaggedError).toBe(TaggedError);
  const result = Result.gen(function* () {
    if (user.id) yield* failure;
    yield* new Missing({ id: 2 });
    return 1;
  });
  expectTypeOf(result).toEqualTypeOf<Result<number, Invalid | Missing>>();
  expect(result.error).toBe(failure);
});

it("compares cycles, sparse arrays and symbol keys consistently", () => {
  const key = Symbol();
  const a: unknown[] = [];
  const b: unknown[] = [];
  a.push({ [key]: a });
  b.push({ [key]: b });
  expect(Equals.equals(a, b)).toBe(true);
  expect(Hash.hash(a)).toBe(Hash.hash(b));
  expect(Equals.equals(new Array(1), [undefined])).toBe(false);
  expect(Equals.equals({ [key]: 1 }, { [key]: 2 })).toBe(false);
  expect(Equals.equals(NaN, NaN)).toBe(true);
  expect(Hash.hash(0)).toBe(Hash.hash(-0));
});

it("honors user-defined equality and hashing", () => {
  class Label implements Equals.Equal {
    text = "Hello";
    [Equals.symbol](other: unknown) {
      return other instanceof Label && this.text.toLowerCase() === other.text.toLowerCase();
    }
    [Hash.symbol]() { return Hash.hash(this.text.toLowerCase()); }
  }
  const a = new Label();
  const b = new Label();
  b.text = "hello";
  expect(Equals.equals(a, b)).toBe(true);
  expect(Hash.hash(a)).toBe(Hash.hash(b));
});

function checkTypes(event: Added | Cleared) {
  // @ts-expect-error Fields are readonly
  user.id = 3;
  // @ts-expect-error Required payload
  new User();
  // @ts-expect-error Missing the Cleared case
  event.match({ Added: e => e.user });
  // @ts-expect-error Reserved discriminant
  class InvalidTag extends Data.TaggedClass("X")<{ _tag: string }> {}
  // @ts-expect-error Data cannot be delegated to generators
  added[Symbol.iterator]();
}
