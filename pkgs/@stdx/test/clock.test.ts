import { assertError } from "@d4ario0/stdx/testing";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { Alarm, Clock, DateTime, Result, Schedule, Temporal } from "@d4ario0/stdx";
import * as Cache from "@d4ario0/stdx/cache";
import * as Cron from "@d4ario0/stdx/cron";
import * as Deferred from "@d4ario0/stdx/deferred";
import * as direct from "@d4ario0/stdx/clock";

afterEach(() => {
  vi.useRealTimers();
});

test("the system clock uses wall and monotonic readings independently", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1234);
  expect(Clock.system.now().epochMilliseconds).toBe(1234);
  expect(direct.now).toBe(Clock.now);
  const before = Clock.monotonic();
  const wait = Clock.sleep(Temporal.Duration.from({ microseconds: 100 }));
  await vi.advanceTimersByTimeAsync(1);
  expect((await wait).ok).toBe(true);
  expect(Clock.monotonic() - before).toBe(1);
});

test("manual time resolves waits in deadline order, including ties", async () => {
  const start = Temporal.Instant.from("2024-01-01T00:00Z");
  const clock = Clock.manual(start);
  const events: string[] = [];
  const waits = [
    clock.sleep(5).then(() => events.push("last")),
    clock.sleep(2).then(() => events.push("first")),
    clock.sleep(2).then(() => events.push("second")),
  ];
  expect(clock.advance(1).ok).toBe(true);
  await Promise.resolve();
  expect(events).toEqual([]);
  clock.advance(Temporal.Duration.from({ milliseconds: 4 }));
  await Promise.all(waits);
  expect(events).toEqual(["first", "second", "last"]);
  expect(clock.now().equals(start.add({ milliseconds: 5 }))).toBe(true);
  expect(clock.monotonic()).toBe(5);
  expect((await clock.sleep(0)).ok).toBe(true);
});

test("fixed durations retain nanoseconds and calendar units cannot mutate time", async () => {
  const clock = Clock.manual();
  const wait = clock.sleep(Temporal.Duration.from({ nanoseconds: 1 }));
  for (const bad of [
    -1,
    Infinity,
    NaN,
    Temporal.Duration.from("P1M"),
    Temporal.Duration.from("P1D"),
  ]) {
    expect(clock.advance(bad).errorOrNull()).toBeInstanceOf(Clock.InvalidDuration);
    expect((await clock.sleep(bad)).errorOrNull()).toBeInstanceOf(Clock.InvalidDuration);
  }
  expect(clock.monotonic()).toBe(0);
  expect(clock.now().epochNanoseconds).toBe(0n);
  clock.advance(0.000001);
  expect((await wait).ok).toBe(true);
  expect(clock.now().epochNanoseconds).toBe(1n);
  const day = DateTime.parseDuration("1 day").flatMap(Clock.milliseconds);
  expect(day.getOrThrow()).toBe(86400000);
  const max = Clock.manual(Temporal.Instant.fromEpochMilliseconds(8640000000000000));
  assertError(max.advance(1));
  expect(max.monotonic()).toBe(0);
});

test("cancelling a wait releases the timer and never affects other waits", async () => {
  vi.useFakeTimers();
  const clock = Clock.manual();
  for (const c of [Clock.system, clock]) {
    const controller = new AbortController();
    const wait = c.sleep(100, controller.signal);
    controller.abort();
    expect((await wait).errorOrNull()).toBeInstanceOf(Clock.Interrupted);
    expect((await c.sleep(0, controller.signal)).errorOrNull()).toBeInstanceOf(Clock.Interrupted);
    expect(vi.getTimerCount()).toBe(0);
  }
});

test("one manual clock drives retry, cache expiration and calendar alarms", async () => {
  const clock = Clock.manual();
  const cache = Cache.make<string, number>({ capacity: 1, ttl: 1000, clock }).getOrThrow();
  Cache.set(cache, "key", 1);
  const fired = Deferred.make<Temporal.Instant>();
  const alarm = Alarm.make(
    (at) => {
      Deferred.succeed(fired, at);
    },
    { clock },
  );
  const next = Cron.parse("* * * * * *").flatMap((c) => Cron.next(c, clock.now()));
  if (next.ok) await alarm.set(next.value);
  let calls = 0;
  const waiting = Deferred.make<void>();
  const retry = Schedule.retry(
    () => {
      Deferred.succeed(waiting, undefined);
      return 1000;
    },
    () => (++calls === 1 ? Result.error("busy") : Result.ok(42)),
    { clock },
  );
  await Deferred.await(waiting);
  clock.advance(999);
  expect(Cache.get(cache, "key")).toBe(1);
  expect(Deferred.isDone(fired)).toBe(false);
  expect(calls).toBe(1);
  clock.advance(1);
  expect((await retry).getOrThrow()).toBe(42);
  expect((await Deferred.await(fired)).getOrThrow().equals(clock.now())).toBe(true);
  expect(Cache.get(cache, "key")).toBeUndefined();
});
