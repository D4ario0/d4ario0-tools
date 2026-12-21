/**
 * Case conversion and word splitting. Identifiers such as `HTTPServer`, `myKey`, `api-v2`
 * and free text such as `Año Nuevo` are split into words, then joined in the requested style.
 *
 * Word boundaries fall before capitals (`myKey` → `my`, `Key`), before the last capital of an
 * acronym (`HTTPServer` → `HTTP`, `Server`), and between letters and digits in the numeric
 * variants. Non-letter, non-digit characters separate words by default.
 *
 * Use {@link slugify} for ASCII URL slugs, and {@link noCase} for custom splitting and joining.
 *
 * @example
 * ```ts
 * import { Str } from "@d4ario0/stdx";
 *
 * Str.camelCase("user_id"); // "userId"
 * Str.pascalCase("http-server"); // "HttpServer"
 * Str.snakeCase("HTTPServer"); // "http_server"
 * ```
 *
 * @module
 */
import { guard } from "../guard.ts";
import type { Panic } from "../panic.ts";

/**
 * Lowercase the string, keeping the literal type when the input is a literal.
 *
 * @param v - The string to convert.
 * @returns The lowercase string. Locale-independent, unlike {@link toLocaleLowerCase}.
 * @example
 * ```ts
 * Str.toLowerCase("ÄB"); // "äb"
 * ```
 * @category casing
 */
export const toLowerCase = <T extends string>(v: T) => v.toLowerCase() as Lowercase<T>;

/**
 * Uppercase the string, keeping the literal type when the input is a literal.
 *
 * @param v - The string to convert.
 * @returns The uppercase string. Locale-independent, unlike {@link toLocaleUpperCase}.
 * @example
 * ```ts
 * Str.toUpperCase("straße"); // "STRASSE"
 * ```
 * @category casing
 */
export const toUpperCase = <T extends string>(v: T) => v.toUpperCase() as Uppercase<T>;

/**
 * Lowercase using locale-specific rules, such as the Turkish dotted/dotless i.
 *
 * @param v - The string to convert.
 * @param locales - BCP 47 locale(s). Defaults to the runtime locale.
 * @returns The lowercase string.
 * @example
 * ```ts
 * Str.toLocaleLowerCase("I", "tr"); // "ı"
 * ```
 * @category casing
 */
export const toLocaleLowerCase = (v: string, locales?: Intl.LocalesArgument) =>
  v.toLocaleLowerCase(locales);

/**
 * Uppercase using locale-specific rules.
 *
 * @param v - The string to convert.
 * @param locales - BCP 47 locale(s). Defaults to the runtime locale.
 * @returns The uppercase string.
 * @example
 * ```ts
 * Str.toLocaleUpperCase("i", "tr"); // "İ"
 * ```
 * @category casing
 */
export const toLocaleUpperCase = (v: string, locales?: Intl.LocalesArgument) =>
  v.toLocaleUpperCase(locales);

const upperFirst = (v: string) => v.replace(/^./su, (c) => c.toUpperCase());

/**
 * Uppercase the first Unicode code point, leaving the rest untouched. Works on surrogate pairs.
 *
 * @param v - The string to capitalize.
 * @returns The string with its first character uppercased.
 * @example
 * ```ts
 * Str.capitalize("élan vital"); // "Élan vital"
 * Str.capitalize("hELLO"); // "HELLO"
 * ```
 * @category casing
 */
export const capitalize = (v: string) => upperFirst(v);

/**
 * Lowercase the first Unicode code point, leaving the rest untouched.
 *
 * @param v - The string to change.
 * @returns The string with its first character lowercased.
 * @example
 * ```ts
 * Str.uncapitalize("HTTP"); // "hTTP"
 * ```
 * @category casing
 */
export const uncapitalize = (v: string) => v.replace(/^./su, (c) => c.toLowerCase());

type Patterns = RegExp | readonly RegExp[];

/**
 * Options for {@link noCase} and the helpers built on it.
 *
 * @category configuration
 */
export interface NoCaseOptions {
  /** Text placed between words. Defaults to a single space. */
  readonly delimiter?: string;
  /**
   * Patterns that mark a boundary between words. Each match inserts a boundary between
   * capture groups 1 and 2, so the pattern should have exactly two groups.
   */
  readonly splitRegExp?: Patterns;
  /** Matches are removed and act as word boundaries. Defaults to anything that is not a letter, mark or digit. */
  readonly stripRegExp?: Patterns;
  /** Applied to each word, with its index and all words. Defaults to lowercasing. */
  readonly transform?: (part: string, index: number, parts: readonly string[]) => string;
}

// Split before capitals in "myKey" and before the final capital in "HTTPServer".
const boundaries = [/([\p{Ll}\p{N}]\p{M}*)(\p{Lu})/gu, /(\p{Lu})(\p{Lu}\p{Ll})/gu];
const numericBoundaries = /* @__PURE__ */ (() => [...boundaries, /(\p{L}\p{M}*)(\p{N})/gu, /(\p{N})(\p{L})/gu])();

const substitute = (v: string, patterns: Patterns, replacement: string) => {
  if (patterns instanceof RegExp) return v.replace(patterns, replacement);
  for (const pattern of patterns) v = v.replace(pattern, replacement);
  return v;
};

const segment = (v: string, split: Patterns, strip: Patterns = /[^\p{L}\p{M}\p{N}]+/gu) => {
  const separated = substitute(v, split, "$1\0$2");
  return substitute(separated, strip, "\0").split("\0").filter(Boolean);
};

/**
 * Split text into words without changing their spelling or case. Acronyms, camel case and
 * numeric runs are split at their natural boundaries.
 *
 * @param v - An identifier or free text.
 * @returns The words, in order. Empty for input with no letters, marks or digits.
 * @example
 * ```ts
 * Str.words("XMLHttpRequest2"); // ["XML", "Http", "Request", "2"]
 * Str.words("  ¿qué pasa?  "); // ["qué", "pasa"]
 * ```
 * @category splitting
 */
export const words = (v: string): string[] => segment(v, numericBoundaries);

/**
 * General-purpose word joiner. The other case helpers are built on it. By default the result is
 * lowercase words joined by spaces.
 *
 * @param v - The text to convert.
 * @param options - Delimiter, split and strip patterns, and a per-word transform.
 * @returns The joined words.
 * @throws {@link Panic} if the transform throws.
 * @example
 * ```ts
 * Str.noCase("myHTTPServer"); // "my http server"
 * Str.noCase("a.b/c", { delimiter: "+" }); // "a+b+c"
 * ```
 * @category splitting
 */
export const noCase = (v: string, options: NoCaseOptions = {}): string => {
  const tokens = segment(v, options.splitRegExp ?? boundaries, options.stripRegExp);
  const transform = options.transform;
  const delimiter = options.delimiter ?? " ";
  if (!transform) return tokens.map((word) => word.toLowerCase()).join(delimiter);
  return guard("Str.noCase transform", () => tokens.map(transform).join(delimiter));
};

const title = (word: string) => capitalize(word.toLowerCase());

/**
 * Capitalize each word, joined by spaces. Uses the same word boundaries as {@link pascalCase}.
 *
 * @param v - The text to convert.
 * @returns The title-cased text.
 * @example
 * ```ts
 * Str.titleCase("the HTTP server"); // "The Http Server"
 * ```
 * @category casing
 */
export const titleCase = (v: string) => noCase(v, { transform: title });

/**
 * Convert to camel case: the first word is lowercase, and each later word is capitalized.
 *
 * @param v - The text to convert.
 * @returns The camel-cased identifier.
 * @example
 * ```ts
 * Str.camelCase("user_id"); // "userId"
 * Str.camelCase("HTTPServer"); // "httpServer"
 * ```
 * @category casing
 */
export const camelCase = (v: string) =>
  noCase(v, {
    delimiter: "",
    transform: (word, i) => (i === 0 ? word.toLowerCase() : title(word)),
  });

/**
 * Convert to Pascal case: every word is capitalized and no delimiter is used.
 *
 * @param v - The text to convert.
 * @returns The Pascal-cased identifier.
 * @example
 * ```ts
 * Str.pascalCase("http-server"); // "HttpServer"
 * ```
 * @category casing
 */
export const pascalCase = (v: string) => noCase(v, { delimiter: "", transform: title });

/**
 * Convert to snake case: lowercase words joined by underscores.
 *
 * @param v - The text to convert.
 * @returns The snake-cased identifier.
 * @example
 * ```ts
 * Str.snakeCase("HTTPServer"); // "http_server"
 * Str.snakeCase("Año Nuevo"); // "año_nuevo"
 * ```
 * @category casing
 */
export const snakeCase = (v: string) => noCase(v, { delimiter: "_" });

/**
 * Convert to kebab case: lowercase Unicode words joined by hyphens. Use {@link slugify} for ASCII output.
 *
 * @param v - Identifier or free text.
 * @returns The converted string, empty when no words remain.
 * @example
 * ```ts
 * Str.kebabCase("Año Nuevo"); // "año-nuevo"
 * ```
 * @category casing
 */
export const kebabCase = (v: string) => noCase(v, { delimiter: "-" });

/**
 * Alias for {@link kebabCase}.
 *
 * @example
 * ```ts
 * Str.toKebabCase("fooBarBaz"); // "foo-bar-baz"
 * ```
 * @category casing
 */
export const toKebabCase = kebabCase;

/**
 * Convert to config case: uppercase words joined by underscores, keeping version groups together.
 *
 * @param v - The text to convert.
 * @returns The config-cased identifier.
 * @example
 * ```ts
 * Str.configCase("api-v2 xml"); // "API_V2_XML"
 * ```
 * @category casing
 */
export const configCase = (v: string) =>
  noCase(v, { delimiter: "_", transform: (word) => word.toUpperCase() });

/**
 * Convert to constant case: uppercase words joined by underscores, with letters and digits split apart.
 *
 * @param v - The text to convert.
 * @returns The constant-cased identifier.
 * @example
 * ```ts
 * Str.constantCase("api-v2"); // "API_V_2"
 * ```
 * @category casing
 */
export const constantCase = (v: string) =>
  noCase(v, {
    delimiter: "_",
    splitRegExp: numericBoundaries,
    transform: (word) => word.toUpperCase(),
  });

/**
 * Alias for {@link snakeCase}. Converts camel case to snake case.
 *
 * @example
 * ```ts
 * Str.camelToSnake("fooBarBaz"); // "foo_bar_baz"
 * ```
 * @category casing
 */
export const camelToSnake = snakeCase;

/**
 * Alias for {@link snakeCase}. Converts Pascal case to snake case.
 *
 * @example
 * ```ts
 * Str.pascalToSnake("FooBar"); // "foo_bar"
 * ```
 * @category casing
 */
export const pascalToSnake = snakeCase;

/**
 * Alias for {@link camelCase}. Converts snake case to camel case.
 *
 * @example
 * ```ts
 * Str.snakeToCamel("foo_bar_baz"); // "fooBarBaz"
 * ```
 * @category casing
 */
export const snakeToCamel = camelCase;

/**
 * Alias for {@link pascalCase}. Converts snake case to Pascal case.
 *
 * @example
 * ```ts
 * Str.snakeToPascal("foo_bar"); // "FooBar"
 * ```
 * @category casing
 */
export const snakeToPascal = pascalCase;

/**
 * Replace every underscore with a hyphen. A plain substitution: no word splitting or case change.
 *
 * @param v - The text to convert.
 * @returns The text with `_` replaced by `-`.
 * @example
 * ```ts
 * Str.snakeToKebab("user_profile_id"); // "user-profile-id"
 * ```
 * @category casing
 */
export const snakeToKebab = (v: string) => v.replaceAll("_", "-");

/**
 * Replace every hyphen with an underscore. A plain substitution: no word splitting or case change.
 *
 * @param v - The text to convert.
 * @returns The text with `-` replaced by `_`.
 * @example
 * ```ts
 * Str.kebabToSnake("user-profile-id"); // "user_profile_id"
 * ```
 * @category casing
 */
export const kebabToSnake = (v: string) => v.replaceAll("-", "_");

/**
 * Whether the string is a URL-safe slug: lowercase ASCII letters and digits, with single
 * internal hyphens or underscores between runs.
 *
 * @param v - The string to test.
 * @returns `true` for a valid slug. Empty strings and leading, trailing or doubled separators are rejected.
 * @example
 * ```ts
 * Str.isSlug("my-first_post2"); // true
 * Str.isSlug("Not--a-slug"); // false
 * ```
 * @category casing
 */
export const isSlug = (v: string): boolean => /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/u.test(v);

/**
 * Convert to an ASCII URL slug. Compatibility forms and accents are folded (`é` → `e`), then all
 * non-alphanumeric runs become single hyphens and the result is lowercased.
 *
 * @param v - The text to convert.
 * @returns The slug, or `""` if no ASCII letters or digits remain.
 * @example
 * ```ts
 * Str.slugify("Crème brûlée!"); // "creme-brulee"
 * Str.slugify("日本語"); // ""
 * ```
 * @category casing
 */
export const slugify = (v: string): string => {
  const ascii = v
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^A-Za-z0-9]+/g, " ");
  return words(ascii).join("-").toLowerCase();
};
