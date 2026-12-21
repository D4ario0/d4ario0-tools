/**
 * Choose a MIME constant, parse a `Content-Type` header or check for JSON and XML
 * media types. The predicates accept `Headers.get` results and return `false`
 * for missing or malformed headers.
 *
 * @example
 * ```ts
 * import { MediaType } from "@d4ario0/stdx";
 *
 * MediaType.isJson("application/problem+json"); // true
 * MediaType.isXml("image/svg+xml"); // true
 * const type = MediaType.parse("text/csv; charset=utf-8").getOrThrow();
 * type.parameters.charset; // "utf-8"
 * ```
 *
 * @module
 */
import { Result } from "../Result.ts";
import * as Str from "../Str.ts";
import { MediaTypeParseError as ParseError } from "./HttpError.ts";
export { ParseError };

/**
 * `application/json`.
 * @category constants
 */
export const json = "application/json";
/**
 * `application/problem+json`.
 * @category constants
 */
export const problemJson = "application/problem+json";
/**
 * `application/xml`.
 * @category constants
 */
export const xml = "application/xml";
/**
 * `application/yaml`.
 * @category constants
 */
export const yaml = "application/yaml";
/**
 * `text/html`.
 * @category constants
 */
export const html = "text/html";
/**
 * `text/plain`.
 * @category constants
 */
export const text = "text/plain";
/**
 * `text/csv`.
 * @category constants
 */
export const csv = "text/csv";
/**
 * `text/css`.
 * @category constants
 */
export const css = "text/css";
/**
 * `text/javascript`.
 * @category constants
 */
export const javascript = "text/javascript";
/**
 * `text/event-stream`.
 * @category constants
 */
export const eventStream = "text/event-stream";
/**
 * `application/x-www-form-urlencoded`.
 * @category constants
 */
export const formUrlEncoded = "application/x-www-form-urlencoded";
/**
 * `multipart/form-data`.
 * @category constants
 */
export const multipartFormData = "multipart/form-data";
/**
 * `application/octet-stream`.
 * @category constants
 */
export const binary = "application/octet-stream";
/**
 * `application/pdf`.
 * @category constants
 */
export const pdf = "application/pdf";
/**
 * `application/zip`.
 * @category constants
 */
export const zip = "application/zip";
/**
 * `image/svg+xml`.
 * @category constants
 */
export const svg = "image/svg+xml";
/**
 * `image/png`.
 * @category constants
 */
export const png = "image/png";
/**
 * `image/jpeg`.
 * @category constants
 */
export const jpeg = "image/jpeg";
/**
 * `image/webp`.
 * @category constants
 */
export const webp = "image/webp";

/**
 * Type, subtype and parameter names are lowercase. Parameter values preserve case.
 * @category types
 */
export interface Parsed {
  readonly type: string;
  readonly subtype: string;
  /** The type/subtype without parameters. */
  readonly essence: string;
  readonly parameters: Readonly<Record<string, string | undefined>>;
}

const invalid = () => Result.error(new ParseError({ message: "Invalid Content-Type header" }));

/**
 * Parse one concrete media type. Quoted values may contain semicolons and
 * escaped characters. The first occurrence of each parameter wins.
 *
 * @returns The parsed type or a {@link ParseError} for a missing, malformed or wildcard media type.
 * @category parsing
 */
export const parse: (value: string | null | undefined) => Result<Parsed, ParseError> = /* @__PURE__ */ Result.fn(function* parse(value: string | null | undefined) {
  if (!value) return yield* invalid();
  const head = /^[ \t]*([!#$%&'*+.^_`|~0-9A-Za-z-]+)\/([!#$%&'*+.^_`|~0-9A-Za-z-]+)[ \t]*/.exec(value);
  if (!head || head[1] === "*" || head[2] === "*") return yield* invalid();
  const type = Str.toLowerCase(head[1]!);
  const subtype = Str.toLowerCase(head[2]!);
  const essence = `${type}/${subtype}`;

  const parameters: Record<string, string> = Object.create(null);
  // Sticky matching keeps quoted delimiters inside their parameter.
  const field = /;[ \t]*([!#$%&'*+.^_`|~0-9a-zA-Z-]+)=(?:([!#$%&'*+.^_`|~0-9a-zA-Z-]+)|"((?:[\t !#-\[\]-~\x80-\xff]|\\[\t -~\x80-\xff])*)")[ \t]*/y;
  field.lastIndex = head[0].length;
  while (field.lastIndex < value.length) {
    const match = field.exec(value);
    if (!match) return yield* invalid();
    const name = Str.toLowerCase(match[1]!);
    parameters[name] ??= match[2] ?? Str.replace(match[3]!, /\\(.)/g, "$1");
  }
  return { type, subtype, essence, parameters };
});

/**
 * Recognize application/json and structured +json types, including problem details.
 * @category inspection
 */
export function isJson(value: string | null | undefined): boolean {
  const result = parse(value);
  return result.ok && (result.value.essence === json ||
    (result.value.subtype.length > 5 && Str.endsWith(result.value.subtype, "+json")));
}

/**
 * Recognize application/xml, text/xml and structured +xml types such as SVG.
 * @category inspection
 */
export function isXml(value: string | null | undefined): boolean {
  const result = parse(value);
  return result.ok && (result.value.essence === xml || result.value.essence === "text/xml" ||
    (result.value.subtype.length > 4 && Str.endsWith(result.value.subtype, "+xml")));
}
