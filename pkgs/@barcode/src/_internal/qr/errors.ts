import { TaggedError } from "@d4ario0/stdx/Data/TaggedErrors";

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

/**
 * No QR code was found or it could not be read. In a camera loop, treat this as a frame miss.
 * @category errors
 */
export class NotFound extends /* @__PURE__ */ TaggedError("Qr.NotFound")<{ message: string }> {}

/**
 * The image is malformed: zero or huge dimensions, or `data` does not match `width * height`.
 * @category errors
 */
export class InvalidImage extends /* @__PURE__ */ TaggedError("Qr.InvalidImage")<{ message: string; cause: unknown }> {}
