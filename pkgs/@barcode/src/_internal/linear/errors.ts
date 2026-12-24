import { TaggedError } from "@d4ario0/stdx/tagged-errors";

/**
 * The barcode formats this package writes and reads, named as in the `BarcodeDetector` spec.
 * @category types
 */
export type LinearFormat = "code_128" | "ean_13" | "ean_8" | "upc_a";

/**
 * The value has characters or a length the format cannot encode.
 * @category errors
 */
export class InvalidInput extends /* @__PURE__ */ TaggedError("Barcode.InvalidInput")<{
  format: LinearFormat;
  message: string;
}> {}

/**
 * The value includes a check digit that does not match the rest of the digits.
 * @category errors
 */
export class CheckDigitMismatch extends /* @__PURE__ */ TaggedError("Barcode.CheckDigitMismatch")<{
  format: LinearFormat;
  message: string;
}> {}
