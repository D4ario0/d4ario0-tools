/**
 * The error types of the text-format codecs, in one place, with `isEncodingError` to tell a codec failure
 * from a schema or I/O error. Each codec has its own tagged class so a caller can handle them separately:
 *
 * | Codec | Errors (tag) |
 * | --- | --- |
 * | `Csv` | `CsvError` (`Csv.CsvError`), `CsvStringifyError` (`Csv.StringifyError`) |
 * | `Toml` | `TomlParseError` (`Toml.ParseError`) |
 * | `Yaml` | `YamlParseError` (`Yaml.ParseError`), `YamlStringifyError` (`Yaml.StringifyError`) |
 * | `Xml` | `XmlParseError` (`Xml.ParseError`), `XmlWriteError` (`Xml.WriteError`), `XmlShapeError` (`Xml.ShapeError`) |
 * | `Png` | `PngInvalidImage` (`Png.InvalidImage`) |
 *
 * You rarely import these classes: each codec module re-exports its own. Use `isEncodingError` when one
 * handler covers several formats, for example a loader that accepts YAML or TOML configuration.
 *
 * @example
 * ```ts
 * import { Yaml, isEncodingError } from "@d4ario0/stdx";
 *
 * const result = Yaml.parse("a: [");
 * if (!result.ok && isEncodingError(result.error)) console.log(result.error._tag); // "Yaml.ParseError"
 * ```
 *
 * @module
 */
import { TaggedError } from "../Data/TaggedErrors.ts";

/**
 * A malformed record, record size violation or header mismatch encountered while reading CSV.
 * @category errors
 */
export class CsvError extends /* @__PURE__ */ TaggedError("Csv.CsvError")<{
  kind: "Options" | "Syntax" | "RecordSize" | "Header";
  /** One-based record number, counting headers and skipped blank lines. */
  record: number;
  /** One-based physical line where this record starts. */
  line: number;
  /** One-based field index for syntax errors only. */
  column?: number;
  message: string;
}> {}

/**
 * An invalid row or writer option passed to `Csv.stringify`. The original exception is available as `cause`.
 * @category errors
 */
export class CsvStringifyError extends /* @__PURE__ */ TaggedError("Csv.StringifyError")<{
  cause: unknown;
  message: string;
}> {}

/**
 * The input was not valid TOML. The message includes the line and column.
 *
 * @category errors
 */
export class TomlParseError extends /* @__PURE__ */ TaggedError("Toml.ParseError")<{
  cause: unknown;
  message: string;
}> {}

/**
 * The input was not valid YAML. `cause` holds the parser's error.
 *
 * @category errors
 */
export class YamlParseError extends /* @__PURE__ */ TaggedError("Yaml.ParseError")<{
  cause: unknown;
  message: string;
}> {}

/**
 * The value cannot be represented as YAML.
 *
 * @category errors
 */
export class YamlStringifyError extends /* @__PURE__ */ TaggedError("Yaml.StringifyError")<{
  cause: unknown;
  message: string;
}> {}

/**
 * XML input was malformed, exceeded a configured limit or contained invalid UTF-8.
 * Namespace-aware readers also report undeclared prefixes.
 *
 * @category errors
 */
export class XmlParseError extends /* @__PURE__ */ TaggedError("Xml.ParseError")<{
  message: string;
  /** 1-based line of the problem, when known. */
  line?: number;
  /** 1-based column of the problem, when known. */
  column?: number;
}> {}

/**
 * The tree cannot be written: an invalid name or character, or a construct the canonical writer
 * does not support (default namespaces, prefixed attributes).
 *
 * @category errors
 */
export class XmlWriteError extends /* @__PURE__ */ TaggedError("Xml.WriteError")<{ message: string }> {}

/**
 * The schema's structure could not be read, or is not something XML can be decoded into.
 * @category errors
 */
export class XmlShapeError extends /* @__PURE__ */ TaggedError("Xml.ShapeError")<{
  message: string;
  /** `"unavailable"`: the schema does not expose its structure (`Xml.decode` then reads it generically). */
  reason?: "unavailable";
}> {}

/**
 * The image is malformed: zero or oversized dimensions, `data`/`pixels` length does not match,
 * a palette that is empty or above 256 colors, an out-of-range channel, or an index past the palette.
 * @category errors
 */
export class PngInvalidImage
  extends /* @__PURE__ */ TaggedError("Png.InvalidImage")<{ message: string }> {}

const constructors = [
  CsvError,
  CsvStringifyError,
  TomlParseError,
  YamlParseError,
  YamlStringifyError,
  XmlParseError,
  XmlWriteError,
  XmlShapeError,
  PngInvalidImage,
] as const;

/**
 * Errors defined by this package. External schema and dependency errors retain their own types.
 * @category types
 */
export type EncodingError = InstanceType<(typeof constructors)[number]>;

/**
 * Narrow an unknown value to a package error without inspecting its message.
 * @category inspection
 */
export const isEncodingError = (value: unknown): value is EncodingError =>
  constructors.some(ErrorClass => value instanceof ErrorClass);
