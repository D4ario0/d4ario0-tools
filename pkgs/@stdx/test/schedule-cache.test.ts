import { assertError } from "@d4ario0/stdx/Testing";
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import * as Schedule from "@d4ario0/stdx/Async/Schedule";
import * as Cache from "@d4ario0/stdx/Cache";
import { AsyncResult, Clock, Result, isPanic } from "@d4ario0/stdx";

test("retry observes bounded exponential backoff and preserves final errors", async () => {
  const delays: number[] = [];
  let attempts = 0;
  const policy = Schedule.jitter(
    Schedule.exponential(100, { retries: 3, maxDelay: 250 }),
    () => 0.5,
  );
  const result = await Schedule.retry(
    policy,
    () => (++attempts === 4 ? Result.ok("ok") : Result.error("no")),
    {
      sleep: (ms) => {
        delays.push(ms);
      },
    },
  );
  assert.equal(result.getOrThrow(), "ok");
  assert.deepEqual(delays, [50, 100, 125]);
  const seen: Array<[number, number, string]> = [];
  let tries = 0;
  await Schedule.retry(
    Schedule.fixed(0, { retries: 2 }),
    () => (++tries === 3 ? Result.ok("ok") : Result.error(`fail ${tries}`)),
    { onRetry: ({ retry, delay, error }) => seen.push([retry, delay, error]) },
  );
  assert.deepEqual(seen, [[1, 0, "fail 1"], [2, 0, "fail 2"]]);
  await assert.rejects(
    Schedule.retry(Schedule.recurs(1), () => Result.error("x"), { onRetry: () => { throw Error("hook"); } }),
    isPanic,
  );
  const stopped = await Schedule.retry(
    Schedule.whileError(Schedule.recurs(5), (error: string) => error !== "stop"),
    () => Result.error("stop"),
  );
  assertError(stopped);
  assert.equal(stopped.error, "stop");
  assertError(Schedule.recurs(-1));
  await assert.rejects(
    Schedule.retry(Schedule.recurs(1), () => {
      throw Error("defect");
    }),
    isPanic,
  );
});

test("cache evicts least recently used and expires at TTL boundary", () => {
  let now = 0;
  const c = Cache.make<string, number | undefined>({
    capacity: 2,
    ttl: 10,
    clock: () => now,
  }).getOrThrow();
  Cache.set(c, "a", undefined);
  Cache.set(c, "b", 2);
  Cache.get(c, "a");
  Cache.set(c, "c", 3);
  assert.equal(Cache.get(c, "b"), undefined);
  assert.equal(Cache.size(c), 2);
  now = 10;
  assert.equal(Cache.size(c), 0);
  assertError(Cache.make({ capacity: -1 }));
});

test("loads deduplicate, failures retry, and invalidation prevents stale writes", async () => {
  const c = Cache.make<string, number, string>({ capacity: 2 }).getOrThrow();
  let calls = 0;
  let resolve!: (value: Result<number, string>) => void;
  const loader = () => {
    calls++;
    return new Promise<Result<number, string>>((r) => {
      resolve = r;
    });
  };
  const a = Cache.getOrLoad(c, "k", loader),
    b = Cache.getOrLoad(c, "k", loader);
  await Promise.resolve();
  assert.equal(calls, 1);
  Cache.invalidate(c, "k");
  const fresh = Cache.getOrLoad(c, "k", () => Result.ok(2));
  resolve(Result.ok(1));
  assert.equal((await a).getOrThrow(), 1);
  assert.equal((await b).getOrThrow(), 1);
  assert.equal((await fresh).getOrThrow(), 2);
  assert.equal(Cache.get(c, "k"), 2);
  assertError(await Cache.getOrLoad(c, "x", () => Result.error("bad")));
  assert.equal((await Cache.getOrLoad(c, "x", () => Result.ok(3))).getOrThrow(), 3);
  await assert.rejects(
    Cache.getOrLoad(c, "z", () => {
      throw Error("defect");
    }),
    isPanic,
  );
});

test("expired recent entries are purged before eviction", () => {
  let now = 0;
  const c = Cache.make<string, number>({ capacity: 2, ttl: 10, clock: () => now }).getOrThrow();
  Cache.set(c, "old", 1);
  now = 5;
  Cache.set(c, "live", 2);
  Cache.get(c, "old");
  now = 10;
  Cache.set(c, "new", 3);
  assert.equal(Cache.get(c, "live"), 2);
  assert.equal(Cache.get(c, "new"), 3);
});

test("a manual cache write wins over an older shared load", async () => {
  const cache = Cache.make<string, number, string>({ capacity: 1 }).getOrThrow();
  const pending = Cache.getOrLoad(cache, "a", () => Result.ok(1));
  Cache.set(cache, "a", 2);
  assert.equal((await pending).getOrThrow(), 1);
  assert.equal(Cache.get(cache, "a"), 2);
  if (false) {
    // @ts-expect-error Concurrent loaders must share the cache's error type.
    await Cache.getOrLoad(cache, "a", () => Result.error(42));
  }
});

test("cached undefined is a hit and concurrent loader defects release all callers", async () => {
  const cache = Cache.make<string, number | undefined>({ capacity: 2 }).getOrThrow();
  Cache.set(cache, "empty", undefined);
  assert.equal(
    (await Cache.getOrLoad(cache, "empty", () => assert.fail())).getOrThrow(),
    undefined,
  );
  const broken = Cache.getOrLoad(cache, "missing", async () => {
    throw Error("bad load");
  });
  const joined = Cache.getOrLoad(cache, "missing", () => Result.ok(2));
  await Promise.all([assert.rejects(broken, isPanic), assert.rejects(joined, isPanic)]);
  assert.equal((await Cache.getOrLoad(cache, "missing", () => Result.ok(3))).getOrThrow(), 3);
});

test("failed clock reads preserve cached entries and pending loads", async () => {
  let now = 0;
  const c = Cache.make<string, number>({
    capacity: 2,
    ttl: 10,
    clock: () => {
      if (now < 0) throw Error("clock failed");
      return now;
    },
  }).getOrThrow();
  Cache.set(c, "live", 1);
  const pending = Cache.getOrLoad(c, "pending", () => Result.ok(2));
  for (const key of ["live", "pending"]) {
    now = -1;
    assert.throws(() => Cache.set(c, key, 9), isPanic);
    now = NaN;
    Cache.set(c, key, 9);
  }
  now = 0;
  await pending;
  assert.equal(Cache.get(c, "live"), 1);
  assert.equal(Cache.get(c, "pending"), 2);
});

test("invalid configuration, policy decisions and failed waits are typed", async () => {
  assert.ok(
    Cache.make({ capacity: 1, ttl: Infinity }).errorOrNull() instanceof Cache.InvalidConfig,
  );
  let attempts = 0;
  const operation = () => {
    attempts++;
    return Result.error("busy");
  };
  for (const invalid of [
    Schedule.recurs(0.5),
    Schedule.fixed(NaN, { retries: 1 }),
    Schedule.exponential(1, { retries: 1, factor: 0 }),
    Schedule.exponential(1, { retries: 1, maxDelay: -1 }),
  ]) {
    assert.ok(
      (await Schedule.retry(invalid, operation)).errorOrNull() instanceof Schedule.InvalidPolicy,
    );
  }
  assert.equal(attempts, 0);
  for (const policy of [() => -1, Schedule.jitter(Schedule.recurs(1), () => 1)]) {
    assert.ok(
      (await Schedule.retry(policy, operation)).errorOrNull() instanceof Schedule.InvalidPolicy,
    );
  }
  const failure = new Clock.Interrupted();
  const result = await Schedule.retry(Schedule.fixed(1, { retries: 1 }), operation, {
    clock: { sleep: () => AsyncResult.error(failure) },
  });
  assert.equal(result.errorOrNull(), failure);
  assert.equal(attempts, 3);
});
