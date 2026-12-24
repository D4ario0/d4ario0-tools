import { assertError } from "@d4ario0/stdx/testing";
import { expect, test } from "vite-plus/test";
import { Equals, Hash, Temporal } from "@d4ario0/stdx";
import * as Cron from "@d4ario0/stdx/cron";
import * as direct from "@d4ario0/stdx/cron";

const instant = (s: string) => Temporal.Instant.from(s);
const from = instant("2024-01-01T00:00:00Z");

test("parses named ranges, steps and lists and normalizes fields", () => {
  const c = direct.parse("*/15 9,17 * JAN MON-FRI").getOrThrow();
  expect(Cron.isCron(c)).toBe(true);
  expect(Cron.next(c, from).getOrThrow().toString()).toBe("2024-01-01T09:00:00Z");
  const equivalent = Cron.make({
    minutes: [0, 15, 30, 45],
    hours: [9, 17],
    months: [1],
    weekdays: [1, 2, 3, 4, 5],
  }).getOrThrow();
  expect(Equals.equals(c, equivalent)).toBe(true);
  expect(Hash.hash(c)).toBe(Hash.hash(equivalent));
  expect(Cron.equals(c, Cron.parse(Cron.format(c)).getOrThrow())).toBe(true);
  expect(Cron.match(c, instant("2024-01-06T09:00:00Z"))).toBe(false);
});

test("seconds, strict boundaries, subsecond input and leap years", () => {
  const c = Cron.parse("*/5 * * * * *").getOrThrow();
  expect(Cron.prev(c, from).getOrThrow().toString()).toBe("2023-12-31T23:59:55Z");
  expect(
    Cron.prev(c, from.add({ nanoseconds: 1 }))
      .getOrThrow()
      .equals(from),
  ).toBe(true);
  const times = Cron.sequence(c, from);
  expect(times.next().value.getOrThrow().toString()).toBe("2024-01-01T00:00:05Z");
  expect(times.next().value.getOrThrow().toString()).toBe("2024-01-01T00:00:10Z");
  const leap = Cron.parse("0 0 29 feb *").getOrThrow();
  expect(Cron.next(leap, instant("2099-01-01T00:00Z")).getOrThrow().toString()).toBe(
    "2104-02-29T00:00:00Z",
  );
});

test("Sunday aliases and restricted days use OR unless explicitly combined", () => {
  const text = "0 0 1 * 7";
  expect(Cron.match(Cron.parse(text).getOrThrow(), from)).toBe(true);
  expect(Cron.match(Cron.parse(text, { and: true }).getOrThrow(), from)).toBe(false);
  expect(Cron.next(Cron.parse(text).getOrThrow(), from).getOrThrow().toString()).toBe(
    "2024-01-07T00:00:00Z",
  );
});

test("rejects malformed, empty and impossible schedules", () => {
  for (const s of [
    "",
    "* *",
    "0 24 * * *",
    "1-0 * * * *",
    "*/0 * * * *",
    "0 0 30 FEB *",
    "0 0 * * xyz",
  ]) {
    expect(Cron.isCronParseError(Cron.parse(s).errorOrNull())).toBe(true);
  }
  assertError(Cron.parse("* * * * *", { timeZone: "No/Such" }));
});

test("skips spring gaps and resolves both directions of a fall overlap", () => {
  const timeZone = "America/New_York";
  const gap = Cron.parse("30 2 * * *", { timeZone }).getOrThrow();
  const before = instant("2024-03-09T07:30Z");
  const after = instant("2024-03-11T06:30Z");
  expect(Cron.next(gap, before).getOrThrow().equals(after)).toBe(true);
  expect(Cron.prev(gap, after).getOrThrow().equals(before)).toBe(true);
  const a = instant("2024-11-03T05:30Z");
  const b = instant("2024-11-03T06:30Z");
  for (const onDstOverlap of ["earlier", "later", "both"] as const) {
    const c = Cron.parse("30 1 * * *", { timeZone, onDstOverlap }).getOrThrow();
    expect(Cron.match(c, a)).toBe(onDstOverlap !== "later");
    expect(Cron.match(c, b)).toBe(onDstOverlap !== "earlier");
    expect(Cron.next(c, a).getOrThrow().equals(b)).toBe(onDstOverlap !== "earlier");
    expect(Cron.prev(c, b).getOrThrow().equals(a)).toBe(onDstOverlap !== "later");
    expect(
      Cron.next(c, a.subtract({ hours: 1 }))
        .getOrThrow()
        .equals(onDstOverlap === "later" ? b : a),
    ).toBe(true);
    expect(
      Cron.prev(c, b.add({ hours: 1 }))
        .getOrThrow()
        .equals(onDstOverlap === "earlier" ? a : b),
    ).toBe(true);
  }
});

test("sparse dates cross multiple zone transitions", () => {
  const c = Cron.parse("0 9 29 FEB *", { timeZone: "America/New_York" }).getOrThrow();
  const start = instant("2024-02-29T14:00Z");
  const next = Cron.next(c, start).getOrThrow();
  expect(next.toString()).toBe("2028-02-29T14:00:00Z");
  expect(Cron.prev(c, next).getOrThrow().equals(start)).toBe(true);
});

test("construction rejects the entire schedule on any invalid field", () => {
  for (const fields of [
    { minutes: [1, 60] },
    { days: [31], months: [4] },
    { timeZone: "Bad/Zone" },
  ]) {
    expect(Cron.make(fields).errorOrNull()).toBeInstanceOf(Cron.CronParseError);
  }
  expect(Cron.parse("1,2,80 * * * *").errorOrNull()).toBeInstanceOf(Cron.CronParseError);
});

test("Temporal limits yield a typed failure and stop iteration", () => {
  const c = Cron.make({}).getOrThrow();
  const last = Temporal.Instant.fromEpochMilliseconds(8640000000000000);
  const first = Temporal.Instant.fromEpochMilliseconds(-8640000000000000);
  expect(Cron.next(c, last).errorOrNull()).toBeInstanceOf(Cron.CronSearchError);
  expect(Cron.prev(c, first).errorOrNull()).toBeInstanceOf(Cron.CronSearchError);
  const sequence = Cron.sequence(c, last);
  expect(sequence.next().value.ok).toBe(false);
  expect(sequence.next().done).toBe(true);
});
