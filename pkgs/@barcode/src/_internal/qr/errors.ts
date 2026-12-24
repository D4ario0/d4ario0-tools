import { TaggedError } from "@d4ario0/stdx/tagged-errors";

/**
 * The text does not fit in version 40, or in the fixed `version`, at this error correction level.
 * @category errors
 */
export class DataTooLong extends /* @__PURE__ */ TaggedError("Qr.DataTooLong")<{ message: string }> {}

/**
 * The text has characters the forced `encoding` cannot hold, or an option is out of range.
 * @category errors
 */
export class InvalidInput extends /* @__PURE__ */ TaggedError("Qr.InvalidInput")<{ message: string; cause: unknown }> {}
