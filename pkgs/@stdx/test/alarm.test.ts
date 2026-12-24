import { afterEach, expect, test, vi } from "vite-plus/test";
import { Alarm, AsyncResult, Clock, Result, Temporal } from "@d4ario0/stdx";
import * as Cron from "@d4ario0/stdx/cron";
import * as direct from "@d4ario0/stdx/alarm";

afterEach(() => {
  vi.useRealTimers();
});

test("one slot supports replacement, cancellation and recurring delivery", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const start = Temporal.Instant.fromEpochMilliseconds(0);
  const c = Cron.parse("* * * * *").getOrThrow();
  const deliveries: number[] = [];
  const alarm = direct.make(async (at) => {
    deliveries.push(at.epochMilliseconds);
    expect((await alarm.get()).getOrThrow()).toBeUndefined();
    const next = Cron.next(c, at);
    if (next.ok) await alarm.set(next.value);
  });
  await alarm.set(start);
  const first = Cron.next(c, start);
  if (first.ok) await alarm.set(first.value);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(deliveries).toEqual([60_000, 120_000]);
  await alarm.delete();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(deliveries).toHaveLength(2);
});

test("long waits never fire early and rejected handlers report errors", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const onError = vi.fn();
  const alarm = Alarm.make(
    async () => {
      throw Error("bad");
    },
    { onError },
  );
  await alarm.set(Temporal.Instant.fromEpochNanoseconds(2_147_483_648_000_001n));
  await vi.advanceTimersByTimeAsync(2_147_483_648);
  expect(onError).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(onError).toHaveBeenCalledOnce();
});

test("backend controls storage and reports typed failures", async () => {
  const alarm = Alarm.fromBackend<"offline">({
    async get() {
      return Result.ok(undefined);
    },
    async set() {
      return Result.error("offline");
    },
    async delete() {
      return Result.ok();
    },
  });
  expect((await alarm.set(Temporal.Now.instant())).errorOrNull()).toBe("offline");
  expect((await alarm.delete()).ok).toBe(true);
});

test("invalid cron input leaves a pending alarm unchanged", async () => {
  vi.useFakeTimers();
  const alarm = Alarm.make(() => {});
  const pending = Temporal.Instant.fromEpochMilliseconds(Date.now() + 60000);
  await alarm.set(pending);
  const next = Cron.parse("0 99 * * *").flatMap((c) => Cron.next(c));
  if (next.ok) await alarm.set(next.value);
  expect((await alarm.get()).getOrThrow()).toBe(pending);
  await alarm.delete();
});

test("failed waits and handler defects remain observable without a hook", async () => {
  const clock = Clock.manual();
  const at = clock.now();
  const failure = new Clock.Interrupted();
  for (const sleep of [
    () => AsyncResult.error(failure),
    () => new AsyncResult<void, Clock.Interrupted>((_, reject) => reject(failure)),
  ]) {
    const alarm = Alarm.make(() => {}, { clock: { ...clock, sleep } });
    await alarm.set(at);
    expect(alarm.lastError()).toMatchObject({ phase: "wait", cause: failure });
    expect((await alarm.get()).getOrThrow()).toBeUndefined();
  }
  const alarm = Alarm.make(
    () => {
      throw failure;
    },
    { clock },
  );
  await alarm.set(at);
  expect(alarm.lastError()).toMatchObject({ phase: "handler", cause: failure });
});

test("a stale rejected wait cannot discard the replacement", async () => {
  const clock = Clock.manual();
  const old = Promise.withResolvers<void>();
  const sleep = vi.fn(clock.sleep).mockImplementationOnce(() => Result.fromAsync(old.promise));
  const alarm = Alarm.make(() => {}, { clock: { ...clock, sleep } });
  await alarm.set(clock.now());
  const replacement = clock.now().add({ seconds: 1 });
  await alarm.set(replacement);
  old.reject(Error("cancelled"));
  await Promise.resolve();
  await Promise.resolve();
  expect((await alarm.get()).getOrThrow()).toBe(replacement);
  expect(alarm.lastError()).toBeUndefined();
  await alarm.delete();
});
