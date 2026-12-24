import { assertError } from "@d4ario0/stdx/testing";
import assert from "node:assert/strict";
import { test, expectTypeOf } from "vite-plus/test";
import * as Semaphore from "@d4ario0/stdx/semaphore";
import { isPanic, Result, Semaphore as Root } from "@d4ario0/stdx";
test("semaphore grants weighted requests in FIFO order and releases only once", async () => {
  const s = Semaphore.make(3).getOrThrow();
  const first = (await Semaphore.acquire(s, 2)).getOrThrow();
  const order: string[] = [];
  const second = Semaphore.acquire(s, 2).then((r) => {
    order.push("second");
    return r.getOrThrow();
  });
  const third = Semaphore.acquire(s, 1).then((r) => {
    order.push("third");
    return r.getOrThrow();
  });
  assert.equal(Semaphore.tryAcquire(s).getOrThrow(), undefined);
  first.release();
  const p2 = await second;
  const p3 = await third;
  assert.deepEqual(order, ["second", "third"]);
  first.release();
  assert.equal(Semaphore.available(s), 0);
  p2.release();
  p3.release();
  assert.equal(Semaphore.available(s), 3);
  assertError(await Semaphore.acquire(s, 4));
});

test("aborting a queued request unblocks its successor", async () => {
  const s = Semaphore.make(2).getOrThrow();
  const held = (await Semaphore.acquire(s)).getOrThrow();
  const controller = new AbortController();
  const cancelled = Semaphore.acquire(s, 2, controller.signal);
  const next = Semaphore.acquire(s);
  controller.abort();
  const cancelledResult = await cancelled;
  assertError(cancelledResult);
  assert.ok(cancelledResult.error instanceof Semaphore.Interrupted);
  const permit = (await next).getOrThrow();
  held.release();
  permit.release();
  assert.equal(Semaphore.available(s), 2);
});

test("withPermits releases after callback rejection and guards defects", async () => {
  const s = Semaphore.make(1).getOrThrow();
  await assert.rejects(
    Semaphore.withPermits(s, 1, () => {
      throw new Error("oops");
    }),
    isPanic,
  );
  assert.equal(Semaphore.available(s), 1);
});

test("local grants reserve permits synchronously and reject invalid weights", async () => {
  const s = Root.make(2).getOrThrow();
  assert.ok(Semaphore.isSemaphore(s));
  assertError(Root.make(0));
  assertError(s.tryAcquire(1.5));
  const pending = s.acquire(2);
  assert.equal(s.available(), 0);
  const permit = (await pending).getOrThrow();
  Semaphore.release(permit);
  assert.equal(s.available(), 2);
  assertError(await s.acquire(1, AbortSignal.abort()));
  assert.equal((await s.withPermits(2, () => 42)).getOrThrow(), 42);
  assert.equal(s.available(), 2);
});

test("custom backends receive capacity, weight and signal and control release", async () => {
  const controller = new AbortController();
  let releases = 0;
  const backend: Semaphore.Backend<"offline"> = {
    async available() {
      return Result.ok(3);
    },
    async tryAcquire() {
      return Result.ok(undefined);
    },
    async acquire(count, signal) {
      assert.equal(count, 2);
      assert.equal(signal, controller.signal);
      return Result.ok({
        async release() {
          releases++;
          return Result.ok();
        },
      });
    },
  };
  const s = Root
    .make(3, {
      backend(capacity) {
        assert.equal(capacity, 3);
        return backend;
      },
    })
    .getOrThrow();
  assert.equal((await Semaphore.available(s)).getOrThrow(), 3);
  assert.equal((await s.tryAcquire()).getOrThrow(), undefined);
  assertError(await s.acquire(4));
  assertError(await s.acquire(1, AbortSignal.abort()));
  const result = await Semaphore.withPermits(s, 2, () => 42, controller.signal);
  expectTypeOf(result).toEqualTypeOf<
    Result<number, "offline" | Semaphore.Interrupted | Semaphore.InvalidWeight>
  >();
  assert.equal(result.getOrThrow(), 42);
  assert.equal(releases, 1);
  await assert.rejects(
    s.withPermits(
      2,
      async () => {
        throw Error();
      },
      controller.signal,
    ),
    isPanic,
  );
  assert.equal(releases, 2);
});

test("backend failures propagate from acquisition and release", async () => {
  const backend: Semaphore.Backend<"offline"> = {
    async available() {
      return Result.error("offline");
    },
    async tryAcquire() {
      return Result.error("offline");
    },
    async acquire() {
      return Result.error("offline");
    },
  };
  const s = Root.make(1, { backend: () => backend }).getOrThrow();
  let ran = false;
  const run = () =>
    s.withPermits(1, () => {
      ran = true;
    });
  assert.equal((await run()).errorOrNull(), "offline");
  assert.equal(ran, false);
  backend.acquire = async () =>
    Result.ok({
      async release() {
        return Result.error("offline");
      },
    });
  assert.equal((await run()).errorOrNull(), "offline");
  assert.equal(ran, true);
});

test("invalid requests leave local state and custom backend untouched", async () => {
  const backend = () => {
    throw Error("invalid capacity reached backend");
  };
  assert.ok(Root.make(0, { backend }).errorOrNull() instanceof Semaphore.InvalidCapacity);
  const local = Root.make(2).getOrThrow();
  assert.ok(local.tryAcquire(0).errorOrNull() instanceof Semaphore.InvalidWeight);
  assert.ok(
    (await local.withPermits(3, () => assert.fail())).errorOrNull() instanceof Semaphore.InvalidWeight,
  );
  assert.equal(local.available(), 2);
  const remote = Root
    .make(1, {
      backend: () => ({
        async available() {
          return Result.ok(1);
        },
        async tryAcquire() {
          return assert.fail();
        },
        async acquire() {
          return assert.fail();
        },
      }),
    })
    .getOrThrow();
  assert.ok((await remote.tryAcquire(2)).errorOrNull() instanceof Semaphore.InvalidWeight);
  assert.ok((await remote.acquire(-1)).errorOrNull() instanceof Semaphore.InvalidWeight);
});
