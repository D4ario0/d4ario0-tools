import { expect, expectTypeOf, it } from "vite-plus/test";
import { DateTime, Temporal, type Result } from "@d4ario0/stdx";
import * as direct from "@d4ario0/stdx/date-time";
import { Temporal as api } from "@d4ario0/stdx/temporal";

it("returns standard Temporal values from both entry points", () => {
  expect(api).toBe(Temporal);
  expect(direct.parseDate).toBe(DateTime.parseDate);
  const leap = DateTime.parseDate("2024-02-29");
  expectTypeOf(leap).toEqualTypeOf<Result<Temporal.PlainDate, DateTime.DateError>>();
  const date = leap.getOrThrow();
  const time = DateTime.parseTime("23:30").getOrThrow();
  expect(date).toBeInstanceOf(Temporal.PlainDate);
  expect(time).toBeInstanceOf(Temporal.PlainTime);
  const next = date.toPlainDateTime(time).add({ hours: 1 });
  expect(next.equals(DateTime.parseDateTime("2024-03-01T00:30").getOrThrow())).toBe(true);
});

it("preserves zones and offsets when converting to an instant", () => {
  const local = DateTime.parseZonedDateTime("2024-02-29T21:00-05:00[America/Guayaquil]").getOrThrow();
  const instant = DateTime.parseInstant("2024-03-01T02:00Z").getOrThrow();
  expect(local.toInstant().equals(instant)).toBe(true);
});

it("keeps the input and original cause for each kind of parsing failure", () => {
  for (const [parse, input, Failure] of [
    [DateTime.parseDate, "2023-02-29", DateTime.DateError],
    [DateTime.parseTime, "25:00", DateTime.TimeError],
    [DateTime.parseDateTime, "2024-02-31T12:00", DateTime.DateTimeError],
    [DateTime.parseZonedDateTime, "2024-01-01T12:00[Invalid/Zone]", DateTime.ZonedDateTimeError],
    [DateTime.parseInstant, "2024-01-01T12:00", DateTime.InstantError],
    [DateTime.parseDuration, "5m!", DateTime.DurationError],
  ] as const) {
    const failure = parse(input).error;
    expect(failure).toBeInstanceOf(Failure);
    expect(failure?.input).toBe(input);
    expect(failure?.cause).toBeInstanceOf(Error);
  }
});

it("supports ISO and exact signed elapsed durations", () => {
  for (const [input, expected] of [
    ["P1Y2M", "P1Y2M"], ["5 minutes", "PT5M"], [" -1H30m ", "-PT1H30M"],
    ["+0.001 µs", "PT0.000000001S"], ["1.5 seconds", "PT1.5S"],
    ["-1w 2d 3h 4m 5s 6ms 7us 8ns", "-PT219H4M5.006007008S"],
  ] as const) {
    const duration = DateTime.parseDuration(input).getOrThrow();
    expect(duration).toBeInstanceOf(Temporal.Duration);
    expect(duration.toString()).toBe(expected);
  }
  for (const input of ["", "-", "5", "1 month", "Infinity", "1h -5m", "0.1ns", "9007199254740992s"]) {
    expect(DateTime.parseDuration(input).error).toBeInstanceOf(DateTime.DurationError);
  }
});

it("distinguishes elapsed hours from a calendar day across a clock change", () => {
  const start = Temporal.ZonedDateTime.from("2024-03-09T12:00[America/New_York]");
  expect(start.add(DateTime.parseDuration("1 day").getOrThrow()).hour).toBe(13);
  expect(start.add(DateTime.parseDuration("P1D").getOrThrow()).hour).toBe(12);
});
