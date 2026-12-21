import { assertError } from "@d4ario0/stdx/Testing";
import assert from "node:assert/strict";
import { test, expectTypeOf } from "vite-plus/test";
import { AsyncResult, Cache, Deferred, Result, Schedule, Semaphore } from "@d4ario0/stdx";
import * as directCache from "@d4ario0/stdx/Cache";
import * as directDeferred from "@d4ario0/stdx/Async/Deferred";
import * as directSchedule from "@d4ario0/stdx/Async/Schedule";
import * as directSemaphore from "@d4ario0/stdx/Async/Semaphore";

test("concurrent callers share one retry sequence and release all permits", async () => {
  const cache = directCache
    .make<string, number, string | Schedule.RetryError>({ capacity: 4 })
    .getOrThrow();
  const gate = directDeferred.make<void>();
  const limit = directSemaphore.make(2).getOrThrow();
  const policy = directSchedule.recurs(1);
  let attempts = 0;
  let peak = 0;
  const load = () =>
    Schedule.retry(policy, async (): Promise<Result<number, string>> => {
      const attempt = ++attempts;
      const lease = (await Semaphore.acquire(limit)).getOrThrow();
      try {
        peak = Math.max(peak, limit.capacity - Semaphore.available(limit));
        await Deferred.await(gate);
        return attempt <= 2 ? Result.error("temporary") : Result.ok(42);
      } finally {
        lease.release();
      }
    });
  const requests = Array.from({ length: 60 }, (_, i) =>
    Cache.getOrLoad(cache, String(i % 2), load),
  );
  Deferred.succeed(gate, undefined);
  const results = await Promise.all(requests);
  assert.equal(peak, 2);
  assert.equal(attempts, 4);
  assert.equal(Semaphore.available(limit), 2);
  assert.equal(Cache.size(cache), 2);
  assert.ok(results.every((result) => result.getOrThrow() === 42));
});

test("generic retry policies preserve the loader's specific error type", async () => {
  const cache = Cache.make<string, number, string | Schedule.RetryError>({
    capacity: 1,
  }).getOrThrow();
  const result = await Cache.getOrLoad(cache, "price", () =>
    Schedule.retry(Schedule.recurs(0), (): Result<number, string> => Result.error("busy")),
  );
  assertError(result);
  assert.equal(result.error, "busy");
});

test("retry and shared loads preserve AsyncResult chains", async () => {
  const load = (): Result<number, "busy"> => Result.ok(21);
  const retry = () => Schedule.retry(Schedule.recurs(1), load);
  expectTypeOf(retry()).toEqualTypeOf<AsyncResult<number, "busy" | Schedule.RetryError>>();
  const c = Cache.make<string, number, "busy" | Schedule.RetryError>({ capacity: 1 }).getOrThrow();
  const doubled = Cache.getOrLoad(c, "x", retry).map((n) => n * 2);
  expectTypeOf(doubled).toEqualTypeOf<AsyncResult<number, "busy" | Schedule.RetryError>>();
  assert.equal((await doubled).getOrThrow(), 42);
});
