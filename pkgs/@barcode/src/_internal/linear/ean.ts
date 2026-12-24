/**
 * EAN-13, EAN-8 and UPC-A encoding, from ISO/IEC 15420. UPC-A is EAN-13 with a leading zero.
 */
import { Result } from "@d4ario0/stdx/result";
import type { Encoded } from "./barcode.ts";
import { CheckDigitMismatch, InvalidInput, type LinearFormat } from "./errors.ts";

/**
 * Element widths of digits 0 to 9 in number set A. Set C has the same widths with the colors
 * swapped, and set B is set C mirrored.
 */
const DIGITS = ["3211", "2221", "2122", "1411", "1132", "1231", "1114", "1312", "1213", "3112"];

/** Number sets of the left half of EAN-13, which encode its first digit. Bit 5 is the leftmost digit; 1 is set B. */
const PARITY = [0b000000, 0b001011, 0b001101, 0b001110, 0b010011, 0b011001, 0b011100, 0b010101, 0b010110, 0b011010];

const LENGTHS = { ean_13: 13, ean_8: 8, upc_a: 12 } as const;

/** GS1 modulo 10 check digit of `digits`: weights 3, 1, 3, ... from the right. */
const checkDigit = (digits: string): string => {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) sum += Number(digits[i]) * ((digits.length - i) % 2 === 1 ? 3 : 1);
  return String((10 - (sum % 10)) % 10);
};

/** Encode `value`, given with or without its check digit. */
export function encodeEan(
  format: Exclude<LinearFormat, "code_128">, op: string, value: string,
): Result<Encoded, InvalidInput | CheckDigitMismatch> {
  const length = LENGTHS[format];
  if (!/^[0-9]+$/.test(value) || (value.length !== length && value.length !== length - 1)) {
    return Result.error(new InvalidInput({ format, message: `${op}: expected ${length - 1} digits, or ${length} with the check digit` }));
  }
  const body = value.slice(0, length - 1);
  const text = body + checkDigit(body);
  if (value.length === length && value !== text) {
    return Result.error(new CheckDigitMismatch({ format, message: `${op}: the check digit of ${value} should be ${text.at(-1)}` }));
  }

  // EAN-13 and UPC-A print 12 digits as bars; the 13th picks the number sets of the left half.
  const full = format === "upc_a" ? `0${text}` : text;
  const bars = format === "ean_8" ? full : full.slice(1);
  const parity = format === "ean_8" ? 0 : PARITY[Number(full[0])]!;
  const half = bars.length / 2;
  const widths = [1, 1, 1];
  for (let i = 0; i < bars.length; i++) {
    if (i === half) widths.push(1, 1, 1, 1, 1);
    const digit = [...DIGITS[Number(bars[i])]!].map(Number);
    widths.push(...(i < half && (parity >> (half - 1 - i)) & 1 ? digit.reverse() : digit));
  }
  widths.push(1, 1, 1);
  return Result.ok({ widths, text });
}
