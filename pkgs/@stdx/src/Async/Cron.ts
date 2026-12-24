/**
 * Parse calendar schedules, test instants and find previous or upcoming occurrences.
 * Five fields imply zero seconds. A sixth field goes first and specifies seconds.
 * The time zone defaults to UTC and repeated local times use the earlier instant by default.
 *
 * @example
 * ```ts
 * import { Cron } from "@d4ario0/stdx";
 *
 * const daily = Cron.parse("0 9 * * *");
 * if (daily.ok) daily.value.format(); // "0 9 * * *"
 * ```
 * @module
 */
import * as Clock from "./Clock.ts";
import * as Equal from "../Equals.ts";
import * as Hash from "../Hash.ts";
import { TaggedError } from "../Data/TaggedErrors.ts";
import { Result } from "../Result.ts";
import { Temporal } from "../Temporal.ts";
import { field, formatField } from "../_internal/cron/fields.ts";

/**
 * Which occurrence of a repeated local time to use when clocks move back.
 *
 * @category types
 */
export type DstOverlapPolicy = "earlier" | "later" | "both";
/**
 * Settings for constructing a schedule.
 *
 * @category configuration
 */
export interface Options {
  readonly timeZone?: string;
  readonly onDstOverlap?: DstOverlapPolicy;
  /** Require both restricted day fields to match instead of either one. */
  readonly and?: boolean;
}

/**
 * The schedule has invalid fields, options or no possible calendar date.
 *
 * @category errors
 */
export class CronParseError extends /* @__PURE__ */ TaggedError("Cron.ParseError")<{
  input: string;
  message: string;
}> {}

const names = ["seconds", "minutes", "hours", "days", "months", "weekdays"] as const;
type Fields = Partial<Record<(typeof names)[number], Iterable<number>>>;
type List = readonly number[];
type ConstructorArgs = [zone: string, overlap: DstOverlapPolicy, and: boolean, seconds: List, minutes: List, hours: List, days: List, months: List, weekdays: List];

const construct = /* @__PURE__ */ Symbol("Cron.construct");

/**
 * A validated schedule with calendar fields and time zone rules. Create one with `Cron.parse` or
 * `Cron.make`. The methods and the module functions do the same.
 *
 * @category types
 */
export class Cron {
  readonly timeZone: string;
  readonly onDstOverlap: DstOverlapPolicy;
  readonly and: boolean;
  readonly seconds: readonly number[];
  readonly minutes: readonly number[];
  readonly hours: readonly number[];
  readonly days: readonly number[];
  readonly months: readonly number[];
  readonly weekdays: readonly number[];
  private constructor(
    timeZone: string,
    onDstOverlap: DstOverlapPolicy,
    and: boolean,
    seconds: readonly number[],
    minutes: readonly number[],
    hours: readonly number[],
    days: readonly number[],
    months: readonly number[],
    weekdays: readonly number[],
  ) {
    this.timeZone = timeZone;
    this.onDstOverlap = onDstOverlap;
    this.and = and;
    this.seconds = seconds;
    this.minutes = minutes;
    this.hours = hours;
    this.days = days;
    this.months = months;
    this.weekdays = weekdays;
    Object.freeze(this);
  }
  /** @hidden */
  static [construct](...args: ConstructorArgs): Cron {
    return new Cron(...args);
  }

  /** Parse five or six cron fields. See {@link parse}. */
  static parse(input: string, options?: Options): Result<Cron, CronParseError> {
    return parse(input, options);
  }
  /** Build a schedule from lists of field values. See {@link make}. */
  static make(values: Fields & Options): Result<Cron, CronParseError> {
    return make(values);
  }

  /** Serialize the fields only. Preserve time zone and matching options separately. */
  format(options?: { includeSeconds?: boolean }): string {
    return format(this, options);
  }
  /** Compare calendar fields, time zones and matching options. */
  equals(other: Cron): boolean {
    return equals(this, other);
  }
  /** Match at one-second resolution. */
  match(at: Temporal.Instant): boolean {
    return match(this, at);
  }
  /** First occurrence strictly after the instant, which defaults to now. See {@link next}. */
  next(at?: Temporal.Instant): Result<Temporal.Instant, CronSearchError> {
    return next(this, at);
  }
  /** Last occurrence strictly before the instant, which defaults to now. See {@link prev}. */
  prev(at?: Temporal.Instant): Result<Temporal.Instant, CronSearchError> {
    return prev(this, at);
  }
  /** Iterate upcoming occurrences, stopping after the first search failure. See {@link sequence}. */
  sequence(at?: Temporal.Instant): IterableIterator<Result<Temporal.Instant, CronSearchError>> {
    return sequence(this, at);
  }

  [Equal.symbol](other: unknown) {
    return isCron(other) && equals(this, other);
  }

  [Hash.symbol]() {
    return Hash.hash([format(this), this.timeZone, this.and, this.onDstOverlap]);
  }
}

const create = /* @__PURE__ */ (() => Cron[construct])();

/**
 * Check whether a value is a schedule.
 *
 * @category inspection
 */
export const isCron = (value: unknown): value is Cron => value instanceof Cron;
/**
 * Check whether a value is a schedule validation error.
 *
 * @category inspection
 */
export const isCronParseError = (value: unknown): value is CronParseError =>
  value instanceof CronParseError;

/**
 * Parse five or six cron fields.
 *
 * @returns A schedule or `CronParseError` for invalid fields, an invalid time zone or overlap policy, or an impossible date.
 *
 * @category construction
 */
export const parse: (input: string, options?: Options) => Result<Cron, CronParseError> = /* @__PURE__ */ Result.fn(function* parse(input: string, options: Options = {}) {
  const invalid = (message: string) => Result.error(new CronParseError({ input, message }));
  const parts = input.trim().split(/\s+/);
  if (parts.length === 5) parts.unshift("0");
  if (parts.length !== 6) return yield* invalid("Expected five or six cron fields");
  const overlap = options.onDstOverlap ?? "earlier";
  if (!["earlier", "later", "both"].includes(overlap)) return yield* invalid("Invalid overlap policy");
  const zone = yield* Result.try(
    () =>
      Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(options.timeZone ?? "UTC")
        .timeZoneId,
    (cause) => new CronParseError({ input, message: String(cause) }),
  );
  const fields = {} as Record<(typeof names)[number], readonly number[]>;
  for (const [i, name] of names.entries()) {
    const parsed = field(parts[i]!, i);
    if (!parsed.ok) return yield* invalid(parsed.error);
    fields[name] = parsed.value;
  }
  const { seconds, minutes, hours, days, months, weekdays } = fields;
  const and =
    days.length === 31 ||
    weekdays.length === 7 ||
    (options.and ?? (parts[3]!.startsWith("*") || parts[5]!.startsWith("*")));
  if (
    and &&
    !months.some(
      (month) => days[0]! <= Temporal.PlainDate.from({ year: 2000, month, day: 1 }).daysInMonth,
    )
  )
    return yield* invalid("No matching calendar date");
  return create(zone, overlap, and, seconds, minutes, hours, days, months, weekdays);
});

/**
 * Validate all fields before constructing a calendar. Empty iterables mean unrestricted.
 *
 * @returns `CronParseError` if reading or validating the fields fails.
 *
 * @category construction
 */
export const make: (values: Fields & Options) => Result<Cron, CronParseError> = /* @__PURE__ */ Result.fn(function* make(values: Fields & Options) {
  const text = yield* Result.try(
    () =>
      names
        .map((name) => {
          const list = values[name];
          if (!list) return name === "seconds" ? "0" : "*";
          return Array.from(list).join(",") || "*";
        })
        .join(" "),
    (cause) => new CronParseError({ input: "", message: String(cause) }),
  );
  return yield* parse(text, values);
});

/**
 * Serialize the fields only. Preserve time zone and matching options separately.
 *
 * @category conversion
 */
export function format(cron: Cron, options: { includeSeconds?: boolean } = {}): string {
  const parts = names.map((name, i) => formatField(cron[name], i));
  if (!options.includeSeconds && parts[0] === "0") parts.shift();
  return parts.join(" ");
}

/**
 * Compare calendar fields, time zones and matching options.
 *
 * @category comparison
 */
export function equals(a: Cron, b: Cron): boolean {
  return (
    a.timeZone === b.timeZone &&
    a.onDstOverlap === b.onDstOverlap &&
    a.and === b.and &&
    format(a) === format(b)
  );
}

function matchesDay(c: Cron, date: Temporal.PlainDate) {
  const day = c.days.includes(date.day);
  const weekday = c.weekdays.includes(date.dayOfWeek % 7);
  return c.months.includes(date.month) && (c.and ? day && weekday : day || weekday);
}

function selected(c: Cron, local: Temporal.ZonedDateTime) {
  return (
    c.onDstOverlap === "both" ||
    local
      .toPlainDateTime()
      .toZonedDateTime(c.timeZone, { disambiguation: c.onDstOverlap })
      .equals(local)
  );
}

/**
 * Match at one-second resolution.
 *
 * @category matching
 */
export function match(c: Cron, at: Temporal.Instant): boolean {
  const local = at.toZonedDateTimeISO(c.timeZone);
  return (
    matchesDay(c, local.toPlainDate()) &&
    c.hours.includes(local.hour) &&
    c.minutes.includes(local.minute) &&
    c.seconds.includes(local.second) &&
    selected(c, local)
  );
}

// Find the first eligible wall time without iterating through individual seconds.
function wallTime(c: Cron, start: Temporal.PlainDateTime, dir: 1 | -1, limit?: Temporal.PlainDate) {
  const hours = dir === 1 ? c.hours : c.hours.toReversed();
  const minutes = dir === 1 ? c.minutes : c.minutes.toReversed();
  const seconds = dir === 1 ? c.seconds : c.seconds.toReversed();
  let date = start.toPlainDate();
  for (let i = 0; i <= 146097; i++, date = date.add({ days: dir })) {
    if (limit && dir * Temporal.PlainDate.compare(date, limit) > 0) return undefined;
    if (!matchesDay(c, date)) continue;
    for (const hour of hours) {
      if (!i && dir * (hour - start.hour) < 0) continue;
      for (const minute of minutes) {
        const sameHour = !i && hour === start.hour;
        if (sameHour && dir * (minute - start.minute) < 0) continue;
        const second = seconds.find(
          (s) => !sameHour || minute !== start.minute || dir * (s - start.second) >= 0,
        );
        if (second !== undefined) return date.toPlainDateTime({ hour, minute, second });
      }
    }
  }
  return undefined;
}

function search(c: Cron, at: Temporal.Instant, dir: 1 | -1): Temporal.Instant | undefined {
  const forward = dir === 1;
  let cursor = at
    .round({ smallestUnit: "second", roundingMode: forward ? "floor" : "ceil" })
    .add({ seconds: dir });
  const endYear = cursor.toZonedDateTimeISO(c.timeZone).year + dir * 400;
  while (true) {
    const local = cursor.toZonedDateTimeISO(c.timeZone);
    if (dir * (local.year - endYear) > 0) return undefined;
    // Search one constant-offset interval at a time. Restart at a transition
    // so a gap is skipped and the second copy of an hour remains reachable.
    const boundary = forward
      ? local.getTimeZoneTransition("next")
      : local.add({ seconds: 1 }).getTimeZoneTransition("previous");
    const limit = boundary
      ?.toInstant()
      .add({ nanoseconds: local.offsetNanoseconds })
      .toZonedDateTimeISO("UTC")
      .toPlainDate();
    const wall = wallTime(c, local.toPlainDateTime(), dir, limit);
    const candidate = wall
      ?.toZonedDateTime("UTC")
      .toInstant()
      .subtract({ nanoseconds: local.offsetNanoseconds });
    if (
      !candidate ||
      (boundary &&
        (forward
          ? candidate.epochNanoseconds >= boundary.epochNanoseconds
          : candidate.epochNanoseconds < boundary.epochNanoseconds))
    ) {
      if (!boundary) return undefined;
      cursor = forward ? boundary.toInstant() : boundary.toInstant().subtract({ seconds: 1 });
      continue;
    }
    if (selected(c, candidate.toZonedDateTimeISO(c.timeZone))) return candidate;
    // Jump over the rejected copy of an overlapping interval.
    const transition =
      c.onDstOverlap === "later"
        ? candidate.toZonedDateTimeISO(c.timeZone).getTimeZoneTransition("next")
        : candidate
            .add({ seconds: 1 })
            .toZonedDateTimeISO(c.timeZone)
            .getTimeZoneTransition("previous");
    if (!transition) return undefined;
    const before = transition.subtract({ seconds: 1 });
    const width = before.offsetNanoseconds - transition.offsetNanoseconds;
    const shift = forward
      ? c.onDstOverlap === "earlier"
        ? width
        : 0
      : c.onDstOverlap === "later"
        ? -width
        : 0;
    cursor = transition.toInstant().add({ nanoseconds: shift, seconds: forward ? 0 : -1 });
  }
}

/**
 * No occurrence was found or the search exceeded the Temporal range.
 *
 * @category errors
 */
export class CronSearchError extends /* @__PURE__ */ TaggedError("Cron.SearchError")<{
  message: string;
  cause?: unknown;
}> {}

const occurrence = /* @__PURE__ */ Result.fn(function* occurrence(
  c: Cron,
  at: Temporal.Instant,
  dir: 1 | -1,
) {
  const found = Result.try(
    () => search(c, at, dir),
    (cause) => new CronSearchError({ message: "Occurrence outside Temporal range", cause }),
  );
  if (!found.ok) return yield* found;
  if (found.value === undefined) return yield* new CronSearchError({ message: "No matching occurrence" });
  return found.value;
});

/**
 * First occurrence strictly after the supplied instant.
 *
 * @returns `CronSearchError` if no occurrence is found or the search exceeds the Temporal range.
 *
 * @category search
 */
export const next = (c: Cron, at = Clock.now()): Result<Temporal.Instant, CronSearchError> => occurrence(c, at, 1);
/**
 * Last occurrence strictly before the supplied instant.
 *
 * @returns `CronSearchError` if no occurrence is found or the search exceeds the Temporal range.
 *
 * @category search
 */
export const prev = (c: Cron, at = Clock.now()): Result<Temporal.Instant, CronSearchError> => occurrence(c, at, -1);

/**
 * Stop after yielding the first search failure.
 *
 * @category search
 */
export function* sequence(
  c: Cron,
  at = Clock.now(),
): IterableIterator<Result<Temporal.Instant, CronSearchError>> {
  while (true) {
    const result = next(c, at);
    yield result;
    if (!result.ok) return;
    at = result.value;
  }
}
