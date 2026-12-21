/**
 * Read and write CSV as a whole string or a stream of text or UTF-8 chunks.
 * Cells stay strings, so identifiers such as `001` keep their leading zeros.
 *
 * Set `headers: true` to read objects keyed by the first row. To write objects,
 * supply `columns` in output order. Malformed records and records exceeding
 * `maxRecordSize` (1,048,576 UTF-16 code units by default) return a {@link CsvError}.
 * Invalid output options or rows return a {@link StringifyError}. Streams yield
 * the first failure and then stop.
 *
 * @example
 * ```ts
 * import { Result } from "@d4ario0/stdx";
 * import { Csv } from "@d4ario0/stdx";
 *
 * const output = Result.gen(function* () {
 *   const rows = yield* Csv.parse('name,id,role\n"Lee, Jo",001,admin', { headers: true });
 *   // [{ name: "Lee, Jo", id: "001", role: "admin" }]
 *   const text = yield* Csv.stringify(rows, { columns: ["name", "id"], headers: true });
 *   return text;
 * });
 *
 * if (output.ok) console.log(output.value); // 'name,id\r\n"Lee, Jo",001'
 * ```
 * @module
 */

import { Result } from "../Result.ts";
import { CsvError, CsvStringifyError as StringifyError } from "./EncodingError.ts";
export { CsvError, StringifyError };
import type { Source } from "../Stream/AsyncIter.ts";
import * as TextStream from "../Stream/TextStream.ts";
import { isError } from "../Data/TaggedErrors.ts";

/**
 * A positional CSV record. Cells retain whitespace, leading zeros and quoted line breaks.
 * @category types
 */
export type Row = readonly string[];
type Fields = Record<string, string>;
type Input = Row | Readonly<Record<string, string | undefined>>;
type Output<H extends boolean> = H extends true ? Fields : string[];

/**
 * Shared settings for {@link parse}, {@link decodeString} and {@link decode}.
 * @category configuration
 */
export interface DecodeOptions<H extends boolean = boolean> {
  /** One UTF-16 code unit except a double quote, CR or LF. Defaults to a comma. */
  readonly delimiter?: string;
  /** Use the first retained row as unique object keys and require matching widths. Defaults to false. */
  readonly headers?: H;
  /** Skip blank lines. By default each yields one empty cell. Quoted empty cells are always kept. */
  readonly ignoreEmptyLines?: boolean;
  /** Maximum UTF-16 code units per record, including quotes and delimiters but excluding
   * the record separator. Defaults to 1,048,576. Use `Infinity` to disable the limit. */
  readonly maxRecordSize?: number;
}

/**
 * Shared settings for {@link stringify}, {@link encodeString} and {@link encode}.
 * @category configuration
 */
export interface EncodeOptions {
  /** One UTF-16 code unit except a double quote, CR or LF. Defaults to a comma. */
  readonly delimiter?: string;
  /** Record separator. Defaults to CRLF (`\r\n`). */
  readonly newline?: "\n" | "\r\n";
  /** Required for object rows. Keys set output order. Missing or `undefined` values become empty cells. */
  readonly columns?: readonly string[];
  /** Write `columns` first, even for empty input. Requires `columns`. Defaults to false. */
  readonly headers?: boolean;
}

/**
 * Narrow an unknown error to {@link CsvError}, for example when handling UTF-8 and CSV errors together.
 *
 * @example
 * ```ts
 * const failed = Csv.parse("a,b\n\"unterminated");
 * if (!failed.ok && Csv.isCsvError(failed.error)) console.log(failed.error.line);
 * ```
 * @category inspection
 */
export const isCsvError = (value: unknown): value is CsvError => value instanceof CsvError;

const validDelimiter = (delimiter: string) => delimiter.length === 1 && !/["\r\n]/.test(delimiter);

function parser<H extends boolean>(options: DecodeOptions<H>, stripBom: boolean) {
  const delimiter = options.delimiter ?? ",";
  if (!validDelimiter(delimiter)) {
    throw new CsvError({ kind: "Options", line: 1, record: 1, message: "Invalid CSV delimiter" });
  }
  const limit = options.maxRecordSize ?? 1048576;
  if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1)) {
    throw new CsvError({ kind: "Options", line: 1, record: 1, message: "maxRecordSize must be a positive integer or Infinity" });
  }
  let keys: string[] | undefined;
  let row: string[] = [];
  let cell = "";
  let state: "plain" | "quoted" | "closing" = "plain";
  let size = 0;
  let record = 1;
  let line = 1;
  let start = 1;
  let previousCR = false;

  function fail(kind: CsvError["kind"], reason: string): never {
    const column = kind === "Syntax" ? row.length + 1 : undefined;
    const position = column ? `row ${record}, field ${column}` : `row ${record}`;
    throw new CsvError({ kind, record, line: start, column, message: `${reason} at ${position}` });
  }

  function finish() {
    let value: Fields | string[] | undefined;
    if (size || !options.ignoreEmptyLines) {
      row.push(cell);
      if (!options.headers) value = row;
      else if (!keys) {
        if (new Set(row).size !== row.length) fail("Header", "Duplicate column name");
        keys = row;
      } else {
        if (keys.length !== row.length) fail("Header", "Column count differs from header");
        value = Object.fromEntries(keys.map((key, i) => [key, row[i]!]));
      }
    }
    record++;
    start = line;
    row = [];
    cell = "";
    size = 0;
    state = "plain";
    if (value) return value as Output<H>;
  }

  // A closing quote or CR may be the first half of an escape or CRLF across chunks.
  return function* feed(chunk?: string) {
    if (chunk === undefined) {
      if (state === "quoted") fail("Syntax", "Unterminated quoted field");
      if (size) {
        const last = finish();
        if (last) yield last;
      }
      return;
    }
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i];
      if (stripBom) {
        stripBom = false;
        if (c === "\uFEFF") continue;
      }
      const crlf = previousCR && c === "\n";
      previousCR = c === "\r";
      if (c === "\r" || c === "\n") {
        if (!crlf) line++;
        if (state !== "quoted") {
          if (!crlf) {
            const item = finish();
            if (item) yield item;
          }
          continue;
        }
      }
      if (++size > limit) fail("RecordSize", "Record exceeds maxRecordSize");
      if (state === "quoted") {
        if (c === '"') state = "closing";
        else cell += c;
      } else if (c === delimiter) {
        row.push(cell);
        cell = "";
        state = "plain";
      } else if (c === '"') {
        if (state === "closing") cell += '"';
        else if (cell) fail("Syntax", "Unexpected quote");
        state = "quoted";
      } else {
        if (state === "closing") fail("Syntax", "Unexpected text after closing quote");
        cell += c;
      }
    }
  };
}

/**
 * Read a complete CSV document. Empty input yields an empty array. A leading BOM is ignored.
 *
 * @param text - CSV with CRLF, LF or CR separators. Escape a quote inside a quoted cell by doubling it.
 * @param options - See {@link DecodeOptions}.
 * @returns Rows of strings, objects with `headers: true`, or the first {@link CsvError}.
 * Invalid options return a `CsvError` with kind `Options`.
 * @example
 * ```ts
 * Csv.parse('"Lee, Jo",001').getOrThrow(); // [["Lee, Jo", "001"]]
 * Csv.parse("id;name\n001;Jo", { delimiter: ";", headers: true }).getOrThrow(); // [{ id: "001", name: "Jo" }]
 * ```
 * @category decoding
 */
export function parse<H extends boolean = false>(text: string, options: DecodeOptions<H> = {}): Result<Output<H>[], CsvError> {
  try {
    const feed = parser(options, true);
    const rows: Output<H>[] = [];
    for (const item of feed(text)) rows.push(item);
    for (const item of feed()) rows.push(item);
    return Result.ok(rows);
  } catch (error) {
    if (isCsvError(error)) return Result.error(error);
    throw error;
  }
}

function records<H extends boolean>(
  chunks: Source<string>, options: DecodeOptions<H>, stripBom: boolean,
): AsyncGenerator<Result<Output<H>, CsvError>>;
function records<H extends boolean>(
  chunks: Source<Result<string, TextStream.DecodeError>>, options: DecodeOptions<H>, stripBom: boolean,
): AsyncGenerator<Result<Output<H>, CsvError | TextStream.DecodeError>>;
async function* records(
  chunks: Source<string | Result<string, TextStream.DecodeError>>, options: DecodeOptions, stripBom: boolean,
): AsyncGenerator<Result<Output<boolean>, CsvError | TextStream.DecodeError>> {
  try {
    const feed = parser(options, stripBom);
    for await (const chunk of chunks) {
      if (typeof chunk !== "string" && !chunk.ok) return yield Result.error(chunk.error);
      for (const item of feed(typeof chunk === "string" ? chunk : chunk.value)) yield Result.ok(item);
    }
    for (const item of feed()) yield Result.ok(item);
  } catch (error) {
    if (!isCsvError(error)) throw error;
    yield Result.error(error);
  }
}

/**
 * Read CSV incrementally, preserving quoted fields and escapes across chunk boundaries.
 *
 * @param chunks - A synchronous or asynchronous iterable of text chunks.
 * @param options - See {@link DecodeOptions}.
 * @returns An async generator yielding one `Ok` per record. It stops after the first `Err(CsvError)`.
 * Invalid options yield a `CsvError` before reading input.
 * @example
 * ```ts
 * import { AsyncIter, Csv } from "@d4ario0/stdx";
 *
 * const rows = Csv.decodeString(['"one\n', 'two",3']);
 * (await AsyncIter.collectResult(rows)).getOrThrow(); // [["one\ntwo", "3"]]
 * ```
 * @category decoding
 */
export function decodeString<H extends boolean = false>(chunks: Source<string>, options: DecodeOptions<H> = {}) {
  return records(chunks, options, true);
}

/**
 * Read UTF-8 CSV incrementally. A character may span multiple byte chunks.
 *
 * @param chunks - A synchronous or asynchronous iterable of bytes, such as a response body.
 * @param options - See {@link DecodeOptions}.
 * @returns One result per record. A `CsvError` for malformed CSV or `TextStream.DecodeError`
 *   for invalid UTF-8 ends the stream.
 * Invalid options yield a `CsvError` before reading input.
 * @example
 * ```ts
 * import { AsyncIter, Csv } from "@d4ario0/stdx";
 *
 * const bytes = Utf8.encode("name\nJo");
 * (await AsyncIter.collectResult(Csv.decode([bytes], { headers: true }))).getOrThrow(); // [{ name: "Jo" }]
 * ```
 * @category decoding
 */
export function decode<H extends boolean = false>(chunks: Source<Uint8Array>, options: DecodeOptions<H> = {}) {
  return records(TextStream.decode(chunks), options, false);
}

function writer(options: EncodeOptions) {
  const delimiter = options.delimiter ?? ",";
  if (!validDelimiter(delimiter)) throw new TypeError("Invalid CSV delimiter");
  const newline = options.newline ?? "\r\n";
  const { columns } = options;
  if (options.headers && !columns) throw new TypeError("Writing headers requires columns");
  if (newline !== "\n" && newline !== "\r\n") throw new TypeError("Invalid newline");

  function format(input: unknown): string {
    let row: readonly unknown[];
    if (Array.isArray(input)) row = input;
    else if (columns && input && typeof input === "object") {
      const fields = input as Record<string, unknown>;
      row = columns.map(key => Object.hasOwn(fields, key) && fields[key] !== undefined ? fields[key] : "");
    } else throw new TypeError("Expected a row or an object with configured columns");
    if (!row.length) throw new TypeError("CSV rows need at least one field");
    return Array.from(row, value => {
      if (typeof value !== "string") throw new TypeError("Expected a CSV string cell");
      return value.includes(delimiter) || /["\r\n]|^\uFEFF/.test(value) || (row.length === 1 && !value)
        ? `"${value.replaceAll('"', '""')}"` : value;
    }).join(delimiter);
  }
  return { format, newline, header: options.headers ? format(columns) : undefined };
}

const writeError = (cause: unknown) => new StringifyError({
  cause, message: isError(cause) ? cause.message : "Cannot serialize to CSV",
});

/**
 * Serialize a table without a trailing newline. Fields containing delimiters, quotes or line
 * breaks are quoted. A single empty cell is written as `""` to distinguish it from an empty table.
 *
 * @param rows - Nonempty string rows or objects with keys selected by `columns`.
 * @param options - See {@link EncodeOptions}.
 * @returns CSV text or a {@link StringifyError} for invalid options or rows.
 * @example
 * ```ts
 * Csv.stringify([["a,b", 'say "hi"']]).getOrThrow(); // '"a,b","say ""hi"""'
 * Csv.stringify([{ id: "001" }], { columns: ["id"], headers: true }).getOrThrow(); // "id\r\n001"
 * ```
 * @category encoding
 */
export function stringify(rows: readonly Input[], options: EncodeOptions = {}): Result<string, StringifyError> {
  return Result.try(() => {
    const { format, header, newline } = writer(options);
    const lines = header === undefined ? [] : [header];
    for (const row of rows) lines.push(format(row));
    return lines.join(newline);
  }, writeError);
}

/**
 * Write one string per record, including the optional header.
 * Every record ends with the configured newline, including the last.
 *
 * @param rows - A synchronous or asynchronous iterable of string rows or objects.
 * @param options - See {@link EncodeOptions}. Object rows require `columns`.
 * @returns One result per record, ending with a `StringifyError` for invalid options or rows.
 * @example
 * ```ts
 * import { AsyncIter, Csv } from "@d4ario0/stdx";
 *
 * const lines = Csv.encodeString([["a"], ["b"]], { newline: "\n" });
 * (await AsyncIter.collectResult(lines)).getOrThrow(); // ["a\n", "b\n"]
 * ```
 * @category encoding
 */
export async function* encodeString(rows: Source<Input>, options: EncodeOptions = {}): AsyncGenerator<Result<string, StringifyError>> {
  const prepared = Result.try(() => writer(options), writeError);
  if (!prepared.ok) {
    yield prepared;
    return;
  }
  const { format, header, newline } = prepared.value;
  if (header !== undefined) yield Result.ok(header + newline);
  for await (const row of rows) {
    const line = Result.try(() => format(row) + newline, writeError);
    yield line;
    if (!line.ok) return;
  }
}

/**
 * Write one UTF-8 byte array per record, including the optional header.
 * Every record ends with the configured newline, including the last.
 *
 * @param rows - A synchronous or asynchronous iterable of string rows or objects.
 * @param options - See {@link EncodeOptions}. Object rows require `columns`.
 * @returns One result per record, ending with a `StringifyError` for invalid options or rows.
 * @example
 * ```ts
 * import { AsyncIter, Csv } from "@d4ario0/stdx";
 *
 * const chunks = (await AsyncIter.collectResult(Csv.encode([["a"]]))).getOrThrow();
 * new TextDecoder().decode(chunks[0]); // "a\r\n"
 * ```
 * @category encoding
 */
export async function* encode(rows: Source<Input>, options?: EncodeOptions) {
  const encoder = new TextEncoder();
  for await (const line of encodeString(rows, options)) yield line.map(text => encoder.encode(text));
}
