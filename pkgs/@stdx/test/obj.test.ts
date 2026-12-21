import { unwrapError } from "@d4ario0/stdx/Testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { Obj, isPanic } from "@d4ario0/stdx";
import * as direct from "@d4ario0/stdx/Obj";

test("object predicates distinguish records, instances and null", () => {
  assert.equal(direct.get, Obj.get);
  for (const v of [null, 0, "a", undefined, () => 1]) {
    assert.equal(Obj.isObject(v), false);
    assert.equal(Obj.isPlainObject(v), false);
  }
  for (const v of [[], new Date(), new (class {})()]) {
    assert.ok(Obj.isObject(v));
    assert.equal(Obj.isPlainObject(v), false);
  }
  assert.ok(Obj.isPlainObject({}));
  assert.ok(Obj.isPlainObject(Object.create(null)));
});

test("lookup distinguishes inherited, absent, hidden and undefined properties", () => {
  const v = Object.defineProperty({ a: undefined }, "hidden", { value: 1 });
  assert.ok(Obj.has(v, "hidden"));
  assert.equal(Obj.get(v, "hidden"), 1);
  assert.equal(Obj.get(v, "a"), undefined);
  assert.ok(Obj.has(v, "a"));
  for (const key of ["missing", "toString", "__proto__", Symbol()]) {
    assert.equal(Obj.has(v, key), false);
    assert.equal(Obj.get(v, key), undefined);
  }
  const rows = [{ id: 1 }, { id: 2 }];
  const ids: (number | undefined)[] = rows.map(Obj.prop("id"));
  assert.equal(Obj.prop("id")(Object.create({ id: 3 })), undefined);
  const id: number | undefined = Obj.get(rows[0]!, "id");
  assert.deepEqual(ids, [id, 2]);
});

test("enumeration includes enumerable symbols and stringifies numeric keys", () => {
  const s = Symbol();
  const hidden = Object.defineProperty({}, "hidden", { value: 42 });
  assert.ok(Obj.isEmpty(hidden));
  assert.ok(Obj.isNonEmpty({ [s]: 1 }));
  const v = { a: "x", 2: 3, [s]: true };
  Object.defineProperty(v, "hidden", { value: 42 });
  assert.deepEqual(Obj.keys(v), ["2", "a", s]);
  assert.deepEqual(Obj.values(v), [3, "x", true]);
  const pairs: (["2", number] | ["a", string] | [typeof s, boolean])[] = Obj.entries(v);
  assert.deepEqual(pairs, [["2", 3], ["a", "x"], [s, true]]);
  assert.deepEqual(Obj.fromEntries(pairs), v);
  const built = Obj.fromEntries([["id", 1], ["name", "Ada"], ["id", 2]]);
  const name: string = built.name;
  assert.deepEqual(built, { id: 2, name });
});

test("pick and omit skip excluded getters and inherited properties", () => {
  const s = Symbol();
  const v = { id: 1, [s]: true, 2: 3, get secret() { throw Error("read"); } };
  Object.setPrototypeOf(v, { inherited: 1 });
  const picked: { id: number } = Obj.pick(v, ["id"]);
  assert.deepEqual(picked, { id: 1 });
  assert.deepEqual(Obj.omit(v, ["secret", 2]), { id: 1, [s]: true });
  assert.deepEqual(Obj.pick(v as Record<string, unknown>, ["inherited"]), {});
});

test("shallow writes preserve the source and allow type changes", () => {
  const v = Object.freeze({ id: 1, data: {} });
  const merged = Obj.merge(v, { id: "x", active: true });
  const id: string = merged.id;
  assert.deepEqual(merged, { id: "x", active: true, data: v.data });
  assert.equal(Obj.set(v, "id", "x").id, id);
  assert.equal(Obj.set(v, "new", 2).data, v.data);
  assert.deepEqual(Obj.remove(v, "id"), { data: v.data });
  assert.equal(Obj.update(v, "id", n => String(n)).getOrThrow().id, "1");
  const dict: Record<string, number> = {};
  const r = Obj.update(dict, "missing", () => assert.fail());
  assert.equal(unwrapError(r)._tag, "Obj.MissingKeyError");
  assert.equal(v.id, 1);
});

test("mapping, filtering, collisions and nullish values", () => {
  const s = Symbol();
  const v = Object.freeze({ a: 1, b: 2, [s]: 3 });
  const mapped: { a: string; b: string; [s]: string } =
    Obj.mapValues(v, (n, k) => String(k) + n);
  assert.deepEqual(mapped, { a: "a1", b: "b2", [s]: "Symbol()3" });
  assert.deepEqual(Obj.mapKeys(v, key => key === s ? s : "x"), { x: 2, [s]: 3 });
  assert.deepEqual(Obj.filter(v, n => n > 1), { b: 2, [s]: 3 });
  assert.deepEqual(Obj.filterMap(v, n => n > 1 ? n - 2 : undefined), { b: 0, [s]: 1 });
  assert.deepEqual(Obj.compact({ a: 0, b: false, c: "", d: null, e: undefined }),
    { a: 0, b: false, c: "" });
});

test("special keys remain ordinary own data properties", () => {
  const payload = { injected: true };
  const v = { ["__proto__"]: payload, constructor: payload };
  for (const copy of [
    Obj.set({}, "__proto__", payload),
    Obj.merge({}, v),
    Obj.pick(v, ["__proto__"]),
    Obj.omit(v, ["constructor"]),
    Obj.fromEntries([["__proto__", payload]]),
    Obj.mapKeys({ x: payload }, () => "__proto__"),
    Obj.mapValues(v, x => x),
  ]) {
    assert.equal(Object.getPrototypeOf(copy), Object.prototype);
    assert.equal(Object.hasOwn(copy, "__proto__"), true);
    assert.equal(Reflect.get(copy, "__proto__"), payload);
    assert.ok(!("injected" in copy));
  }
});

test("callback defects retain the original cause", () => {
  const cause = Error("bug");
  const fail = (): never => { throw cause; };
  const v = { a: 1 };
  for (const fn of [
    () => Obj.mapValues(v, fail), () => Obj.mapKeys(v, fail),
    () => Obj.filter(v, fail), () => Obj.filterMap(v, fail),
    () => Obj.update(v, "a", fail),
  ]) assert.throws(fn, e => isPanic(e) && e.cause === cause);
});

test("literal keys narrow own properties and dynamic entries remain optional", () => {
  const v: object = { id: 1 };
  if (Obj.has(v, "id")) assert.equal(v.id, 1);
  const out = Obj.fromEntries([[1, "old"], ["1", 2], ["x", true]]);
  const last: 2 = out[1];
  assert.equal(last, 2);
  const empty: ["id", number][] = [];
  const record = Obj.fromEntries(empty);
  // @ts-expect-error An iterable need not contain every possible key.
  const required: number = record.id;
  assert.equal(required, undefined);
  const s = Symbol();
  const keys = Obj.fromKeys(["__proto__", s], key => String(key));
  const symbolValue: string = keys[s];
  assert.equal(symbolValue, String(s));
  assert.equal(keys.__proto__, "__proto__");
  assert.equal(Object.getPrototypeOf(keys), Object.prototype);
  assert.throws(() => Obj.fromKeys(["a"], () => { throw Error(); }), isPanic);
});
