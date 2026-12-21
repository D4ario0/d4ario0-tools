/**
 * Text and binary encodings with typed decode failures.
 * @module
 */
/** Encode bytes or text and decode standard or URL-safe Base64. */
export * as Base64 from "./Base64.ts";
/** Encode bytes or text as hexadecimal, decode hex strings and generate random hex. */
export * as Hex from "./Hex.ts";
/** Parse, validate and serialize JSON with typed failures. */
export * as Json from "./Json.ts";
/** Encode strings as UTF-8 and detect malformed byte sequences when decoding. */
export * as Utf8 from "./Utf8.ts";
/** Encode strings as little- or big-endian UTF-16 and decode bytes strictly, with byte order mark handling. */
export * as Utf16 from "./Utf16.ts";
/** Read and write RFC 4180 CSV, including streaming input. */
export * as Csv from "./Csv.ts";
/** Parse, validate and serialize TOML 1.0. */
export * as Toml from "./Toml.ts";
/** Parse, validate and serialize YAML. */
export * as Yaml from "./Yaml.ts";
/** Parse, stream, validate and canonically write XML 1.0. */
export * as Xml from "./Xml.ts";
/** Encode RGBA or palette pixels as PNG. */
export * as Png from "./Png.ts";
export { isEncodingError, type EncodingError } from "./EncodingError.ts";
