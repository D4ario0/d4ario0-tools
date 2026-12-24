import { assertError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { test, expectTypeOf } from "vite-plus/test";
import { AsyncResult, Deferred as root, Result } from "@d4ario0/stdx";
import * as Deferred from "@d4ario0/stdx/deferred";

test("await supports chaining before and after completion", async () => {
  assert.equal(root, Deferred.Deferred);
  const d = Deferred.make<number, "missing">();
  assert.ok(Deferred.isDeferred(d));
  assert.equal(Deferred.isDeferred({}), false);
  assert.equal(Deferred.isDone(d), false);
  const next = Deferred.await(d).flatMap(n => Result.ok(n + 1));
  expectTypeOf(next).toEqualTypeOf<AsyncResult<number, "missing">>();
  const result = Result.ok(2);
  assert.ok(Deferred.complete(d, result));
  assert.equal(Deferred.fail(d, "missing"), false);
  assert.equal(await Deferred.await(d), result);
  assert.equal((await next).getOrThrow(), 3);
});

test("deferred shares one immutable completion with all waiters", async () => {
  const d = Deferred.make<number, string>();
  const a = Deferred.await(d);
  const b = Deferred.await(d);
  assert.equal(Deferred.poll(d), undefined);
  assert.equal(Deferred.fail(d, "bad"), true);
  assert.equal(Deferred.succeed(d, 3), false);
  const result = await a;
  assertError(result);
  assert.equal(result.error, "bad");
  assert.equal(await a, await b);
  const polled = Deferred.poll(d);
  assert.ok(polled);
  assertError(polled);
  assert.equal(polled.error, "bad");
  const success = Deferred.make<undefined>();
  assert.ok(Deferred.succeed(success, undefined));
  assert.ok(Deferred.isDone(success));
  assert.equal((await Deferred.await(success)).getOrThrow(), undefined);
});

// Compile-time checks: stateful handles must not be structurally forged or widened.
function typeChecks(
  unknownValue: Deferred.Deferred<unknown, unknown>,
  textValue: Deferred.Deferred<string, string>,
) {
  // @ts-expect-error Deferred value types are invariant.
  const text: Deferred.Deferred<string, unknown> = unknownValue;
  // @ts-expect-error Deferred error types are invariant.
  const error: Deferred.Deferred<unknown, string> = unknownValue;
  // @ts-expect-error Widening would allow completing with the wrong value.
  const widened: Deferred.Deferred<unknown, string> = textValue;
  // @ts-expect-error Completion must match the declared success type.
  Deferred.complete(textValue, Result.ok(42));
  // @ts-expect-error A success-only deferred cannot fail.
  Deferred.fail(Deferred.make<number>(), "unexpected");
  void [text, error, widened];
}
void typeChecks;
