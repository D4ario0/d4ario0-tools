/**
 * String utilities for predicates, lookups, search, trimming, padding, splitting and truncation.
 *
 * Offsets and lengths count UTF-16 code units, as in JavaScript, so a character outside the
 * Basic Multilingual Plane has length 2. Use {@link codePointAt} for code points.
 *
 * Lookups return `undefined` on a miss. Padding, repetition, truncation and chunking
 * return `InvalidLength` for unsupported lengths. Use the casing and line helpers to
 * transform identifiers or process multiline text.
 *
 * @example
 * ```ts
 * import { Str } from "@d4ario0/stdx";
 *
 * Str.capitalize("hello"); // "Hello"
 * Str.at("abc", -1); // "c"
 * Str.indexOf("abc", "z"); // undefined
 * Str.truncate("Hello, world", 8); // Ok("Hello, …")
 * ```
 *
 * @module
 */

import { Result } from "./Result.ts";
import { TaggedError } from "./Data/TaggedErrors.ts";
import { isSafeInteger } from "./Num.ts";
export * from "./_internal/str/case.ts";
export * from "./_internal/str/lines.ts";

/**
 * The empty string.
 *
 * @example
 * ```ts
 * Str.empty === ""; // true
 * ```
 * @category constants
 */
export const empty = "";

/**
 * Type guard for strings.
 *
 * @param v - Any value.
 * @returns `true` when `v` is a primitive string (not a `String` object).
 * @example
 * ```ts
 * Str.isString("a"); // true
 * Str.isString(new String("a")); // false
 * ```
 * @category inspection
 */
export const isString = (v: unknown): v is string => typeof v === "string";

/**
 * Whether the string has no code units. Narrows the type to `""`.
 *
 * @param v - The string to test.
 * @returns `true` for `""`. Whitespace-only strings are not empty.
 * @example
 * ```ts
 * Str.isEmpty(""); // true
 * Str.isEmpty(" "); // false
 * ```
 * @category inspection
 */
export const isEmpty = (v: string): v is "" => v === "";

/**
 * Whether the string has at least one code unit. Whitespace-only strings count as non-empty;
 * combine with {@link hasNonWhitespace} to reject them.
 *
 * @param v - The string to test.
 * @returns `true` when `v.length > 0`.
 * @example
 * ```ts
 * Str.isNonEmpty(" "); // true
 * Str.isNonEmpty(""); // false
 * ```
 * @category inspection
 */
export const isNonEmpty = (v: string): boolean => v !== "";

/**
 * Whether the string is one or more ASCII digits `0`–`9`. Leading zeroes are allowed, and
 * the empty string is rejected.
 *
 * @param v - The string to test.
 * @returns `true` for a non-empty run of ASCII digits only.
 * @example
 * ```ts
 * Str.isDigits("0042"); // true
 * Str.isDigits("4.2"); // false
 * Str.isDigits(""); // false
 * ```
 * @category inspection
 */
export const isDigits = (v: string): boolean => /^\d+$/u.test(v);

/**
 * Whether the string contains at least one character that is not whitespace.
 *
 * @param v - The string to test.
 * @returns `true` if any non-whitespace character is present.
 * @example
 * ```ts
 * Str.hasNonWhitespace(" \t\n"); // false
 * Str.hasNonWhitespace(" a "); // true
 * ```
 * @category inspection
 */
export const hasNonWhitespace = (v: string): boolean => /\S/.test(v);

/**
 * Whether the string has no lone surrogates, so it can be encoded to UTF-8 without loss.
 *
 * @param v - The string to test.
 * @returns `true` for well-formed UTF-16.
 * @example
 * ```ts
 * Str.isWellFormed("ok 😀"); // true
 * Str.isWellFormed("\uD800"); // false (lone high surrogate)
 * ```
 * @category inspection
 */
export const isWellFormed = (v: string): boolean => v.isWellFormed();

/**
 * The number of UTF-16 code units. Equivalent to `v.length`; provided for pipelines.
 *
 * @param v - The string to measure.
 * @returns The code-unit count.
 * @example
 * ```ts
 * Str.length("😀"); // 2
 * ```
 * @category comparison
 */
export const length = (v: string): number => v.length;

/**
 * Exact code-unit equality.
 *
 * @param v - The first string.
 * @param other - The second string.
 * @returns `true` when both strings have identical code units. No normalization is applied.
 * @example
 * ```ts
 * Str.equals("é", "é"); // false (different code units)
 * ```
 * @category comparison
 */
export const equals = (v: string, other: string): boolean => v === other;

/**
 * Order strings by UTF-16 code units. This is not locale-aware: `"Z"` sorts before `"a"`.
 * Use {@link localeCompare} for human-facing order.
 *
 * @param v - The first string.
 * @param other - The second string.
 * @returns `-1`, `0` or `1`.
 * @example
 * ```ts
 * Str.compare("a", "b"); // -1
 * Str.compare("Z", "a"); // -1 (uppercase sorts first in code-unit order)
 * ```
 * @category comparison
 */
export const compare = (v: string, other: string): -1 | 0 | 1 =>
  v < other ? -1 : v > other ? 1 : 0;

/**
 * Locale-aware ordering using `String.prototype.localeCompare`, normalized to `-1`, `0` or `1`.
 *
 * @param v - The first string.
 * @param other - The second string.
 * @param locales - BCP 47 locale(s). Defaults to the runtime locale.
 * @param options - Collator options, such as `{ sensitivity: "base" }`.
 * @returns `-1`, `0` or `1`.
 * @example
 * ```ts
 * Str.localeCompare("a", "B", "en"); // -1
 * Str.localeCompare("a", "A", "en", { sensitivity: "base" }); // 0
 * ```
 * @category comparison
 */
export const localeCompare = (
  v: string, other: string, locales?: Intl.LocalesArgument, options?: Intl.CollatorOptions,
): -1 | 0 | 1 => {
  const order = v.localeCompare(other, locales, options);
  return order < 0 ? -1 : order > 0 ? 1 : 0;
};

// -- access ------------------------------------------------------------------

/**
 * Read an ASCII digit at a non-negative integer offset, as a number.
 *
 * @param v - The string to read.
 * @param index - A zero-based UTF-16 offset.
 * @returns A number from 0 to 9, or `undefined` for a missing offset, a non-integer offset, or a non-digit.
 * @example
 * ```ts
 * Str.digitAt("09", 1); // 9
 * Str.digitAt("a9", 0); // undefined
 * ```
 * @category inspection
 */
export const digitAt = (v: string, index: number): number | undefined => {
  if (!Number.isInteger(index)) return undefined;
  const digit = v.charCodeAt(index) - 48;
  return digit >= 0 && digit <= 9 ? digit : undefined;
};

/**
 * Read one UTF-16 code unit. A negative index counts from the end.
 *
 * @param v - The string to read.
 * @param index - An integer offset; negative values count from the end.
 * @returns The one-unit string, or `undefined` when the index is out of range.
 * @example
 * ```ts
 * Str.at("abc", -1); // "c"
 * Str.at("abc", 5); // undefined
 * ```
 * @category inspection
 */
export const at = (v: string, index: number) => v.at(index);

/**
 * Read one UTF-16 code unit at a non-negative offset.
 *
 * @param v - The string to read.
 * @param index - A zero-based offset.
 * @returns The one-unit string, or `undefined` when the offset is out of range.
 * @example
 * ```ts
 * Str.charAt("abc", 1); // "b"
 * Str.charAt("abc", 9); // undefined
 * ```
 * @category inspection
 */
export const charAt = (v: string, index: number): string | undefined => v.charAt(index) || undefined;

/**
 * Read the UTF-16 code unit at an offset as a number.
 *
 * @param v - The string to read.
 * @param index - A zero-based offset.
 * @returns The code unit (0–65535), or `undefined` when the offset is out of range.
 * @example
 * ```ts
 * Str.charCodeAt("A", 0); // 65
 * ```
 * @category inspection
 */
export const charCodeAt = (v: string, index: number): number | undefined => {
  const code = v.charCodeAt(index);
  return Number.isNaN(code) ? undefined : code;
};

/**
 * Read the Unicode code point that starts at a UTF-16 offset. A surrogate pair is returned as
 * one code point, and a lone surrogate as its own value.
 *
 * @param v - The string to read.
 * @param index - A zero-based UTF-16 offset.
 * @returns The code point (0–0x10FFFF), or `undefined` when the offset is out of range.
 * @example
 * ```ts
 * Str.codePointAt("😀", 0); // 128512
 * ```
 * @category inspection
 */
export const codePointAt = (v: string, index: number) => v.codePointAt(index);

// -- search ------------------------------------------------------------------

/**
 * Whether `part` occurs in the string, optionally starting the search at `position`.
 *
 * @param v - The string to search.
 * @param part - The substring to look for. The empty string always matches.
 * @param position - The UTF-16 offset to start at.
 * @returns `true` when found.
 * @example
 * ```ts
 * Str.includes("hello", "ell"); // true
 * ```
 * @category search
 */
export const includes = (v: string, part: string, position?: number) => v.includes(part, position);

/**
 * Whether the string begins with `part`, optionally at `position`.
 *
 * @param v - The string to test.
 * @param part - The expected prefix.
 * @param position - The offset at which to test the prefix.
 * @returns `true` when the prefix matches.
 * @example
 * ```ts
 * Str.startsWith("https://x", "https:"); // true
 * ```
 * @category search
 */
export const startsWith = (v: string, part: string, position?: number) => v.startsWith(part, position);

/**
 * Whether the string ends with `part`, considering only the first `end` code units.
 *
 * @param v - The string to test.
 * @param part - The expected suffix.
 * @param end - Treat the string as if it were this long.
 * @returns `true` when the suffix matches.
 * @example
 * ```ts
 * Str.endsWith("file.ts", ".ts"); // true
 * ```
 * @category search
 */
export const endsWith = (v: string, part: string, end?: number) => v.endsWith(part, end);

const found = (index: number) => index < 0 ? undefined : index;

/**
 * Find the first offset of a substring.
 *
 * @param v - The string to search.
 * @param part - The substring to find.
 * @param position - The offset to start searching from.
 * @returns The first UTF-16 offset, or `undefined` when absent.
 * @example
 * ```ts
 * Str.indexOf("a-b-c", "-"); // 1
 * Str.indexOf("abc", "z"); // undefined
 * ```
 * @category search
 */
export const indexOf = (v: string, part: string, position?: number) => found(v.indexOf(part, position));

/**
 * Find the last offset of a substring.
 *
 * @param v - The string to search.
 * @param part - The substring to find.
 * @param position - The offset to search backward from.
 * @returns The last UTF-16 offset, or `undefined` when absent.
 * @example
 * ```ts
 * Str.lastIndexOf("a-b-c", "-"); // 3
 * ```
 * @category search
 */
export const lastIndexOf = (v: string, part: string, position?: number) => found(v.lastIndexOf(part, position));

/**
 * Find the first offset that matches a regular expression. The pattern's `g` and `y` flags are ignored.
 *
 * @param v - The string to search.
 * @param pattern - The pattern to find.
 * @returns The first match offset, or `undefined` when there is no match.
 * @example
 * ```ts
 * Str.search("abc123", /\d/); // 3
 * ```
 * @category search
 */
export const search = (v: string, pattern: RegExp) => found(v.search(pattern));

/** Add the `g` flag required by native `matchAll` and `replaceAll`, preserving `lastIndex`. */
const withGlobal = (pattern: RegExp) => {
  if (pattern.global) return pattern;
  const copy = new RegExp(pattern.source, pattern.flags + "g");
  copy.lastIndex = pattern.lastIndex;
  return copy;
};

/**
 * Return the first match with its captures, or all full matches without captures for a global pattern.
 *
 * @param v - The string to match.
 * @param pattern - The pattern to match.
 * @returns The native `RegExpMatchArray`, or `undefined` when there is no match.
 * @example
 * ```ts
 * Str.match("v1.2", /(\d+)\.(\d+)/)?.[2]; // "2"
 * ```
 * @category search
 */
export const match = (v: string, pattern: RegExp) => v.match(pattern) ?? undefined;

/**
 * Iterate every match. A non-global pattern is treated as global, so `/\d/` and `/\d/g` give the
 * same matches. The pattern's own `lastIndex` is not changed.
 *
 * @param v - The string to match.
 * @param pattern - The regular expression to apply repeatedly.
 * @returns An iterator of match results.
 * @example
 * ```ts
 * [...Str.matchAll("a1b2", /\d/g)].map(m => m[0]); // ["1", "2"]
 * ```
 * @category search
 */
export const matchAll = (v: string, pattern: RegExp) => v.matchAll(withGlobal(pattern));

// -- transformations ---------------------------------------------------------

/**
 * The type-level result of {@link concat}: the template literal of `A` and `B`.
 *
 * @category types
 */
export type Concat<A extends string, B extends string> = `${A}${B}`;

/**
 * Concatenate two strings, with the result type tracking literal inputs.
 *
 * @param v - The first string.
 * @param other - The string to append.
 * @returns `v` followed by `other`.
 * @example
 * ```ts
 * const path = Str.concat("/api/", "users"); // type "/api/users"
 * ```
 * @category transformation
 */
export const concat = <A extends string, B extends string>(v: A, other: B): Concat<A, B> =>
  `${v}${other}` as Concat<A, B>;

/**
 * Remove leading and trailing whitespace, using the native `String.prototype.trim` definition
 * of whitespace (including line breaks and non-breaking spaces).
 *
 * @param v - The string to trim.
 * @returns The trimmed string.
 * @example
 * ```ts
 * Str.trim("  hi\n"); // "hi"
 * ```
 * @category transformation
 */
export const trim = (v: string) => v.trim();

/**
 * Remove leading whitespace only.
 *
 * @param v - The string to trim.
 * @returns The string without its leading whitespace.
 * @example
 * ```ts
 * Str.trimStart("  hi "); // "hi "
 * ```
 * @category transformation
 */
export const trimStart = (v: string) => v.trimStart();

/**
 * Remove trailing whitespace only.
 *
 * @param v - The string to trim.
 * @returns The string without its trailing whitespace.
 * @example
 * ```ts
 * Str.trimEnd("  hi  "); // "  hi"
 * ```
 * @category transformation
 */
export const trimEnd = (v: string) => v.trimEnd();

/**
 * Replace each lone surrogate with U+FFFD, so the string can be encoded as UTF-8.
 *
 * @param v - The string to repair.
 * @returns A well-formed string.
 * @example
 * ```ts
 * Str.toWellFormed("a\uD800b"); // "a�b"
 * ```
 * @category transformation
 */
export const toWellFormed = (v: string) => v.toWellFormed();

/**
 * Convert to a Unicode normalization form. Use `"NFC"` for the most common canonical composition.
 *
 * @param v - The string to normalize.
 * @param form - `"NFC"` (default), `"NFD"`, `"NFKC"` or `"NFKD"`.
 * @returns The normalized string.
 * @example
 * ```ts
 * Str.normalize("é", "NFC") === "é"; // true
 * ```
 * @category transformation
 */
export const normalize = (v: string, form?: "NFC" | "NFD" | "NFKC" | "NFKD") =>
  v.normalize(form);

/**
 * Extract a substring. Negative indices count from the end; the end is exclusive.
 *
 * @param v - The string to slice.
 * @param start - The starting offset (inclusive).
 * @param end - The ending offset (exclusive). Defaults to the end of the string.
 * @returns The extracted substring.
 * @example
 * ```ts
 * Str.slice("abcdef", -3, -1); // "de"
 * ```
 * @category transformation
 */
export const slice = (v: string, start: number, end?: number) => v.slice(start, end);

/**
 * Extract a substring between two offsets. Unlike {@link slice}, negative values are treated as
 * `0`, and a `start` greater than `end` swaps them.
 *
 * @param v - The string to slice.
 * @param start - The starting offset.
 * @param end - The ending offset (exclusive).
 * @returns The extracted substring.
 * @example
 * ```ts
 * Str.substring("abcdef", 4, 1); // "bcd"
 * ```
 * @category transformation
 */
export const substring = (v: string, start: number, end?: number) => v.substring(start, end);

/**
 * Keep the first `n` code units. Fractional counts round down, and non-positive counts or `NaN` give `""`.
 *
 * @param v - The string to take from.
 * @param n - The number of code units to keep.
 * @returns The first `n` code units.
 * @example
 * ```ts
 * Str.takeLeft("hello", 2); // "he"
 * Str.takeLeft("hello", 0); // ""
 * ```
 * @category transformation
 */
export const takeLeft = (v: string, n: number) => v.slice(0, Math.max(0, n));

/**
 * Keep the last `n` code units. Fractional counts round down, and counts below 1 give `""`.
 *
 * @param v - The string to take from.
 * @param n - The number of code units to keep.
 * @returns The last `n` code units.
 * @example
 * ```ts
 * Str.takeRight("hello", 3); // "llo"
 * ```
 * @category transformation
 */
export const takeRight = (v: string, n: number) =>
  n >= 1 ? v.slice(-Math.floor(n)) : "";

/**
 * The requested string length or count is invalid.
 *
 * @category errors
 */
export class InvalidLength extends /* @__PURE__ */ TaggedError("Str.InvalidLength")<{
  length: number;
  message: string;
  cause?: unknown;
}> {}

const withLength = /* @__PURE__ */ Result.fn(function* withLength(length: number, build: () => string) {
  if (!isSafeInteger(length) || length < 0)
    return yield* Result.error(new InvalidLength({ length, message: "Expected a non-negative safe integer" }));
  return yield* Result.try(build, cause => new InvalidLength({length, message: "String exceeds runtime limits", cause}));
});

/**
 * Pad at the start to a target length, repeating `fill` as needed.
 *
 * @param v - The string to pad.
 * @param size - The target length in code units.
 * @param fill - The padding to repeat. Defaults to a space.
 * @returns The padded string, or `v` if it already fits. `InvalidLength` indicates a negative
 * or unsafe size, a fractional size or an output beyond runtime string limits.
 * @example
 * ```ts
 * Str.padStart("7", 3, "0"); // Ok("007")
 * ```
 * @category transformation
 */
export const padStart = (v: string, size: number, fill?: string) => withLength(size, () => v.padStart(size, fill));

/**
 * Pad at the end to a target length, repeating `fill` as needed.
 *
 * @param v - The string to pad.
 * @param size - The target length in code units.
 * @param fill - The padding to repeat. Defaults to a space.
 * @returns The padded string, or `v` if it already fits. `InvalidLength` indicates a negative
 * or unsafe size, a fractional size or an output beyond runtime string limits.
 * @example
 * ```ts
 * Str.padEnd("ab", 5, "."); // Ok("ab...")
 * ```
 * @category transformation
 */
export const padEnd = (v: string, size: number, fill?: string) => withLength(size, () => v.padEnd(size, fill));

/**
 * Repeat the string `n` times.
 *
 * @param v - The string to repeat.
 * @param n - A non-negative integer count.
 * @returns The concatenated repetitions.
 * Invalid lengths or outputs beyond runtime string limits return `InvalidLength`.
 * @example
 * ```ts
 * Str.repeat("ab", 3); // Ok("ababab")
 * ```
 * @category transformation
 */
export const repeat = (v: string, n: number) => withLength(n, () => v.repeat(n));

/**
 * Replace the first match, or every match for a global regular expression.
 *
 * @param v - The string to edit.
 * @param pattern - A literal string or a regular expression.
 * @param replacement - The replacement. `$1`-style capture references work with a regular expression.
 * @returns A new string.
 * @example
 * ```ts
 * Str.replace("a-b-c", "-", "+"); // "a+b-c"
 * ```
 * @category transformation
 */
export const replace = (v: string, pattern: string | RegExp, replacement: string) =>
  v.replace(pattern, replacement);

/**
 * Replace every match of a string or pattern. A non-global regular expression is treated as global.
 *
 * @param v - The string to edit.
 * @param pattern - A literal string or a regular expression.
 * @param replacement - The replacement text.
 * @returns A new string.
 * @example
 * ```ts
 * Str.replaceAll("a-b-c", "-", "+"); // "a+b+c"
 * ```
 * @category transformation
 */
export const replaceAll = (v: string, pattern: string | RegExp, replacement: string) =>
  v.replaceAll(typeof pattern === "string" ? pattern : withGlobal(pattern), replacement);

/**
 * Split on a separator. Always returns at least one part: an empty input yields `[""]`. When a
 * regular expression has unmatched capture groups, those parts become `""` rather than `undefined`.
 *
 * @param v - The string to split.
 * @param separator - A literal string or a regular expression.
 * @returns A non-empty tuple of parts.
 * @example
 * ```ts
 * Str.split("a,b,,c", ","); // ["a", "b", "", "c"]
 * Str.split("", ","); // [""]
 * ```
 * @category splitting
 */
export const split = (v: string, separator: string | RegExp): [string, ...string[]] => {
  const parts = v.split(separator);
  if (parts.length === 0) parts.push("");
  if (typeof separator !== "string") {
    for (let i = 0; i < parts.length; i++) parts[i] ??= "";
  }
  return parts as [string, ...string[]];
};

/**
 * Limit a string to `max` UTF-16 code units, including the `suffix`. Cuts are moved back one unit
 * if they would split a surrogate pair. If `max` is smaller than the suffix, the suffix itself is truncated.
 *
 * @param v - The string to shorten.
 * @param max - The maximum length in code units. Must be a non-negative safe integer.
 * @param suffix - Appended when truncation happens. Defaults to `"…"`.
 * @returns `v` unchanged when it already fits, otherwise the shortened text with as much of `suffix` as fits.
 * Invalid lengths or outputs beyond runtime string limits return `InvalidLength`.
 * @example
 * ```ts
 * Str.truncate("Hello, world", 8); // Ok("Hello, …")
 * Str.truncate("Hi", 8); // Ok("Hi")
 * ```
 * @category transformation
 */
export const truncate = (v: string, max: number, suffix = "…") => withLength(max, () => {
  if (v.length <= max) return v;
  const prefix = (text: string, n: number) =>
    text.slice(0, /[\uD800-\uDBFF]/.test(text.charAt(n - 1)) ? n - 1 : n);
  return suffix.length >= max ? prefix(suffix, max) : prefix(v, max - suffix.length) + suffix;
});

/**
 * Split into chunks of at most `size` UTF-16 code units. May split surrogate pairs.
 *
 * @returns An empty array for empty input, or `InvalidLength` unless `size` is a positive safe integer.
 * @example
 * ```ts
 * Str.chunks("abcde", 2); // Ok(["ab", "cd", "e"])
 * ```
 * @category splitting
 */
export const chunks = /* @__PURE__ */ Result.fn(function* chunks(v: string, size: number) {
  if (!isSafeInteger(size) || size < 1)
    return yield* Result.error(new InvalidLength({ length: size, message: "Expected a positive safe integer" }));
  const parts: string[] = [];
  for (let i = 0; i < v.length; i += size) parts.push(v.slice(i, i + size));
  return parts;
});
