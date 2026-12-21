/**
 * Parse URLs, join paths, compare origins, edit query parameters without mutation and convert
 * `file:` URLs to and from native paths.
 * Path and query edits preserve string references as strings and return new objects for `URL` inputs.
 *
 * Parsing follows the WHATWG URL standard, the same rules the platform `URL` uses. Failures are
 * returned as a `Result` with a {@link ParseError}.
 *
 * @example
 * ```ts
 * import { Url } from "@d4ario0/stdx";
 *
 * const items = Url.parse("https://api.example.com/v1/items");
 * if (items.ok) Url.withQuery(items.value, { page: "2", tag: ["a", "b"] });
 * // https://api.example.com/v1/items?page=2&tag=a&tag=b
 * ```
 *
 * @module
 */
import { Result } from "./Result.ts";
import { TaggedError } from "./Data/TaggedErrors.ts";
import * as Schema from "./Schema.ts";
import * as Str from "./Str.ts";
import * as Base64 from "./Encoding/Base64.ts";

/**
 * Parsing failed because the input or base was not a valid URL.
 *
 * @category errors
 */
export class ParseError extends /* @__PURE__ */ TaggedError("Url.ParseError")<{
  cause: unknown;
  message: string;
}> {}

/**
 * Resolve a reference against an optional base using native URL rules. An absolute reference
 * does not need a base, but a supplied base must still be valid.
 *
 * @param v - The URL string or relative reference.
 * @param base - The base URL that a relative reference resolves against.
 * @returns The parsed `URL` or a {@link ParseError} for an invalid URL or base, or a relative reference without a base.
 * @example
 * ```ts
 * Url.parse("/docs?x=1", "https://example.com/app/"); // Ok(https://example.com/docs?x=1)
 * Url.parse("not a url"); // Err(ParseError)
 * ```
 * @category parsing
 */
export const parse = (v: string, base?: string | URL): Result<URL, ParseError> =>
  Result.try(() => new URL(v, base), (cause) => new ParseError({ cause, message: "Invalid URL or base" }));

/**
 * Check whether two URLs share a scheme, host and port. URLs with an opaque origin (reported as `"null"`,
 * such as `data:` URLs) are never equal, even to themselves.
 *
 * @param a - The first URL.
 * @param b - The second URL.
 * @returns `true` when both have the same non-opaque origin.
 * @example
 * ```ts
 * Url.isSameOrigin(new URL("https://a.test/x"), new URL("https://a.test/y")); // true
 * Url.isSameOrigin(new URL("https://a.test/"), new URL("http://a.test/")); // false
 * ```
 * @category comparison
 */
export const isSameOrigin = (a: URL, b: URL): boolean =>
  a.origin !== "null" && a.origin === b.origin;

type Scalar = string | number | boolean;
/**
 * Arrays repeat a key, null and empty arrays remove it, and undefined skips it.
 * @category types
 */
export type Query = Readonly<Record<string, Scalar | readonly Scalar[] | null | undefined>>;

/**
 * Parse a query string with or without its leading question mark.
 * @category parsing
 */
export const parseQuery = (value: string): URLSearchParams => new URLSearchParams(value);

/**
 * Read the first occurrence, preserving empty strings.
 * @category inspection
 */
export const getParam = (params: URLSearchParams, name: string): string | undefined =>
  params.get(name) ?? undefined;

/**
 * Replace fields in a copy. Scalar replacements retain their original position.
 * @category updates
 */
export function setQuery(params: URLSearchParams, fields: Query): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (value === null || Array.isArray(value)) {
      next.delete(key);
      if (value) for (const item of value) next.append(key, String(item));
    } else {
      next.set(key, String(value));
    }
  }
  return next;
}

/**
 * Encode query fields without a leading question mark.
 * @category conversion
 */
export const stringifyQuery = (fields: Query): string =>
  setQuery(new URLSearchParams(), fields).toString();

/**
 * Group all values per key, including duplicates, in a prototype-free record.
 * @category conversion
 */
export function toRecord(params: URLSearchParams): Record<string, string[]> {
  const out: Record<string, string[]> = Object.create(null);
  for (const [key, value] of params) (out[key] ??= []).push(value);
  return out;
}

/**
 * Validate grouped values, including an array for each single-valued field.
 *
 * @returns The validated value, `SchemaError` for reported issues, `AsyncSchemaError`
 *   for a promise, or `ValidatorError` if validation throws.
 * @category validation
 */
export const decodeQuery = <S extends Schema.StandardSchemaV1>(schema: S, params: URLSearchParams) =>
  Schema.parse(schema, toRecord(params));

/**
 * Query-only helpers for native URLSearchParams.
 * @category query
 */
export const UrlParams = {
  parse: parseQuery,
  stringify: stringifyQuery,
  get: getParam,
  set: setQuery,
  toRecord,
  decode: decodeQuery,
} as const;

export declare namespace UrlParams {
  type Fields = Query;
}

// Split only the reference's query, leaving relative paths and fragments intact.
function parts(value: string) {
  const hash = Str.indexOf(value, "#") ?? value.length;
  const path = Str.slice(value, 0, hash);
  const start = Str.indexOf(path, "?") ?? path.length;
  return { path: Str.slice(path, 0, start), search: Str.slice(path, start), hash: Str.slice(value, hash) };
}

/**
 * Read the query of an absolute URL or relative reference as grouped values.
 * @category inspection
 */
export function getQuery(value: URL | string): Record<string, string[]> {
  return toRecord(typeof value === "string" ? parseQuery(parts(value).search) : value.searchParams);
}

function edit(value: string | URL, update: (params: URLSearchParams) => URLSearchParams) {
  const { path, search, hash } = parts(String(value));
  const params = update(parseQuery(search));
  const next = path + (params.size ? "?" + params : "") + hash;
  return typeof value === "string" ? next : new URL(next);
}

/**
 * Merge fields into an absolute URL or relative reference, preserving the fragment.
 * @category updates
 */
export function withQuery(value: URL, fields: Query): URL;
export function withQuery(value: string, fields: Query): string;
export function withQuery(value: string | URL, fields: Query): string | URL;
export function withQuery(value: string | URL, fields: Query) {
  return edit(value, params => setQuery(params, fields));
}

/**
 * Remove every occurrence of the given keys, or the whole query if omitted.
 * @category updates
 */
export function withoutQuery(value: URL, keys?: readonly string[]): URL;
export function withoutQuery(value: string, keys?: readonly string[]): string;
export function withoutQuery(value: string | URL, keys?: readonly string[]): string | URL;
export function withoutQuery(value: string | URL, keys?: readonly string[]) {
  return edit(value, params => {
    if (!keys) return new URLSearchParams();
    for (const key of keys) params.delete(key);
    return params;
  });
}

/**
 * Append path fragments before the base query and hash. Only slashes at the
 * join boundaries are collapsed. Escape query and hash delimiters in paths.
 * @example
 * ```ts
 * Url.join("/api/?lang=en", "/users", "42"); // "/api/users/42?lang=en"
 * ```
 * @category updates
 */
export function join(base: URL, ...paths: string[]): URL;
export function join(base: string, ...paths: string[]): string;
export function join(base: URL | string, ...paths: string[]): URL | string;
export function join(base: URL | string, ...paths: string[]) {
  const { path, search, hash } = parts(String(base));
  const authority = /^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/]*/i.exec(path)?.[0] ?? "";
  let joined = Str.slice(path, authority.length);
  for (const part of paths) {
    if (!part) continue;
    let end = joined.length;
    while (end && joined[end - 1] === "/") end--;
    const suffix = Str.replace(part, /^\/+/, "");
    const slash = joined || authority || Str.startsWith(part, "/") ? "/" : "";
    const escaped = Str.replaceAll(Str.replaceAll(suffix, "?", "%3F"), "#", "%23");
    joined = Str.slice(joined, 0, end) + slash + escaped;
  }
  const next = authority + joined + search + hash;
  return typeof base === "string" ? next : new URL(next);
}

/**
 * A `file:` URL could not be converted to a native path, or a path to a `file:` URL.
 *
 * @category errors
 */
export class FilePathError extends /* @__PURE__ */ TaggedError("Url.FilePathError")<{
  input: string;
  message: string;
  cause?: unknown;
}> {}

/**
 * Path conventions for {@link toFilePath} and {@link fromFilePath}. Defaults to POSIX; `@d4ario0/stdx`
 * cannot detect the host OS portably, so pass `windows: true` on Windows hosts.
 *
 * @category files
 */
export interface FilePathOptions {
  readonly windows?: boolean;
}

const filePathError = (input: string, message: string, cause?: unknown) =>
  Result.error(new FilePathError({ input, message, cause }));

/**
 * Convert a `file:` URL to a native absolute path, decoding percent-escapes.
 * POSIX accepts an empty or `localhost` host. Windows maps `file:///C:/x` to `C:\x` and
 * `file://server/share/x` to `\\server\share\x`.
 *
 * @returns The path, `ParseError` for an invalid URL string, or `FilePathError` for another
 * scheme, a remote host on POSIX, an encoded separator, a NUL byte or a malformed escape.
 * @example
 * ```ts
 * Url.toFilePath("file:///var/my%20app/data"); // Ok("/var/my app/data")
 * Url.toFilePath("file:///C:/Users/me", { windows: true }); // Ok("C:\\Users\\me")
 * ```
 * @category files
 */
export function toFilePath(url: URL | string, options: FilePathOptions = {}): Result<string, ParseError | FilePathError> {
  const parsed = typeof url === "string" ? parse(url) : Result.ok(url);
  if (!parsed.ok) return parsed;
  const { protocol, hostname, pathname, href } = parsed.value;
  if (protocol !== "file:") return filePathError(href, `Expected a file: URL, got ${protocol}`);
  if (/%2f/i.test(pathname) || (options.windows && /%5c/i.test(pathname))) {
    return filePathError(href, "File URL path must not contain encoded separators");
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (cause) {
    return filePathError(href, "File URL path has a malformed percent-escape", cause);
  }
  if (decoded.includes("\0")) return filePathError(href, "File URL path must not contain NUL");
  if (!options.windows) {
    if (hostname !== "" && hostname !== "localhost") return filePathError(href, `File URL host must be empty or localhost, got ${hostname}`);
    return Result.ok(decoded);
  }
  const native = decoded.replaceAll("/", "\\");
  if (hostname !== "" && hostname !== "localhost") return Result.ok(`\\\\${hostname}${native}`);
  if (!/^\\[A-Za-z]:(\\|$)/.test(native)) return filePathError(href, "Windows file URL must start with a drive letter");
  return Result.ok(native.length === 3 ? native.slice(1) + "\\" : native.slice(1));
}

const escapePath = (path: string) => path
  .replaceAll("%", "%25").replaceAll("\\", "%5C").replaceAll("\n", "%0A").replaceAll("\r", "%0D")
  .replaceAll("\t", "%09").replaceAll("?", "%3F").replaceAll("#", "%23");

/**
 * Convert a native absolute path to a `file:` URL. Characters with URL meaning (`%`, `?`, `#`)
 * are escaped; the URL parser encodes the rest. Relative paths fail: `@d4ario0/stdx` has no working directory.
 *
 * @example
 * ```ts
 * Url.fromFilePath("/var/my app/#1").map(url => url.href); // Ok("file:///var/my%20app/%231")
 * Url.fromFilePath("\\\\server\\share\\x", { windows: true }).map(url => url.href); // Ok("file://server/share/x")
 * ```
 * @category files
 */
export function fromFilePath(path: string, options: FilePathOptions = {}): Result<URL, FilePathError> {
  let href: string;
  if (!options.windows) {
    if (!path.startsWith("/")) return filePathError(path, "Expected an absolute POSIX path");
    href = "file://" + escapePath(path);
  } else if (/^\\\\[^\\]+\\/.test(path)) {
    const [host = "", ...rest] = path.slice(2).split("\\");
    href = "file://" + host + "/" + rest.map(escapePath).join("/");
  } else if (/^[A-Za-z]:[\\/]/.test(path)) {
    href = "file:///" + path.split(/[\\/]/).map(escapePath).join("/");
  } else {
    return filePathError(path, "Expected an absolute Windows path (C:\\... or \\\\server\\share\\...)");
  }
  return Result.try(() => new URL(href), cause => new FilePathError({ input: path, message: "Invalid file path", cause }));
}

/**
 * Build a `data:` URL. Text is percent-encoded, which keeps SVG and other markup short; bytes are
 * base64-encoded. The media type is written as given, so include parameters such as
 * `charset=utf-8` yourself.
 *
 * @example
 * ```ts
 * Url.dataUrl("image/svg+xml", "<svg/>"); // "data:image/svg+xml,%3Csvg%2F%3E"
 * Url.dataUrl("image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47])); // "data:image/png;base64,iVBORw=="
 * ```
 * @category construction
 */
export const dataUrl = (mediaType: string, data: string | Uint8Array): string =>
  typeof data === "string"
    ? `data:${mediaType},${encodeURIComponent(data)}`
    : `data:${mediaType};base64,${Base64.encode(data)}`;
