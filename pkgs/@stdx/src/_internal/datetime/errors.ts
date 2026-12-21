import { TaggedError } from "../../Data/TaggedErrors.ts";

/** The original input and the exception raised while parsing it. */
type ParseFailure = { input: string; message: string; cause: unknown };

/**
 * The input could not be parsed by `parseDate`.
 *
 * @category errors
 */
export class DateError extends /* @__PURE__ */ TaggedError("DateTime.DateError")<ParseFailure> {}
/**
 * The input could not be parsed by `parseTime`.
 *
 * @category errors
 */
export class TimeError extends /* @__PURE__ */ TaggedError("DateTime.TimeError")<ParseFailure> {}
/**
 * The input could not be parsed by `parseDateTime`.
 *
 * @category errors
 */
export class DateTimeError extends /* @__PURE__ */ TaggedError("DateTime.DateTimeError")<ParseFailure> {}
/**
 * The input could not be parsed by `parseZonedDateTime`.
 *
 * @category errors
 */
export class ZonedDateTimeError extends /* @__PURE__ */ TaggedError("DateTime.ZonedDateTimeError")<ParseFailure> {}
/**
 * The input could not be parsed by `parseInstant`.
 *
 * @category errors
 */
export class InstantError extends /* @__PURE__ */ TaggedError("DateTime.InstantError")<ParseFailure> {}
/**
 * The input could not be parsed by `parseDuration`.
 *
 * @category errors
 */
export class DurationError extends /* @__PURE__ */ TaggedError("DateTime.DurationError")<ParseFailure> {}
