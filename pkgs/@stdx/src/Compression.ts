/**
 * Compress and decompress bytes with gzip, zlib (`deflate`) or raw DEFLATE, using the
 * platform `CompressionStream`. Browsers, Node 22+, Deno, Bun and Workers all have it.
 *
 * `deflate` is the zlib wrapper (RFC 1950), the format PNG and HTTP `Content-Encoding: deflate`
 * use. `deflate-raw` (RFC 1951) has no header or checksum, as in ZIP entries.
 *
 * @example
 * ```ts
 * import { Compression, Utf8 } from "@d4ario0/stdx";
 *
 * const text = await Compression.compress(Utf8.encode("aaaaaaaa"), "gzip")
 *   .flatMap(bytes => Compression.decompress(bytes, "gzip"))
 *   .flatMap(Utf8.decode); // Ok("aaaaaaaa")
 * ```
 * @module
 */
import { Result, type AsyncResult } from "./Result.ts";
import { TaggedError } from "./Data/TaggedErrors.ts";
import { concat } from "./Bytes.ts";

/**
 * Supported formats: `gzip` (RFC 1952), `deflate` (zlib, RFC 1950) and `deflate-raw` (RFC 1951).
 *
 * @category types
 */
export type Format = "gzip" | "deflate" | "deflate-raw";

/**
 * The runtime has no `CompressionStream`, or it does not support the format.
 *
 * @category errors
 */
export class UnsupportedFormatError extends /* @__PURE__ */ TaggedError("Compression.UnsupportedFormatError")<{
  format: Format;
  message: string;
  cause: unknown;
}> {}

/**
 * The input is not valid data in the format: corrupt, truncated, or a checksum mismatch.
 *
 * @category errors
 */
export class DecompressError extends /* @__PURE__ */ TaggedError("Compression.DecompressError")<{
  format: Format;
  message: string;
  cause: unknown;
}> {}

/** A stream pair of either direction. Constructing it throws on unknown formats. */
type Transform = { readonly writable: WritableStream<BufferSource>; readonly readable: ReadableStream<Uint8Array> };

const open = (op: string, format: Format, make: (f: Format) => Transform) =>
  Result.try(() => make(format), cause => new UnsupportedFormatError({
    format,
    message: `${op}: this runtime cannot ${op.endsWith("decompress") ? "decompress" : "compress"} ${format}`,
    cause,
  }));

const run = async (stream: Transform, bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> => {
  const writer = stream.writable.getWriter();
  // Failures also reject the reader below, which is where they are reported.
  writer.write(bytes as Uint8Array<ArrayBuffer>).catch(() => {});
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return concat(...chunks);
    chunks.push(value);
  }
};

const copy = (bytes: Uint8Array): Uint8Array =>
  // A view over a SharedArrayBuffer is not a valid BufferSource for the stream.
  bytes.buffer instanceof ArrayBuffer ? bytes : bytes.slice();

/**
 * Compress bytes. The input is not modified.
 *
 * @returns The compressed bytes, or {@link UnsupportedFormatError} when the runtime lacks the format.
 * @category compression
 */
export const compress = Result.fn("Compression.compress")(async function* (bytes: Uint8Array, format: Format) {
  const stream = yield* open(this.name, format, f => new CompressionStream(f));
  // Compressing valid bytes only fails on a host defect, so it is not an expected error.
  return await run(stream, copy(bytes));
});

/**
 * Decompress bytes. Trailing data after the end of the stream is an error.
 *
 * @returns The original bytes, {@link DecompressError} for invalid input, or
 *   {@link UnsupportedFormatError} when the runtime lacks the format.
 * @category compression
 */
export const decompress = Result.fn("Compression.decompress")(async function* (bytes: Uint8Array, format: Format) {
  const op = this.name;
  const stream = yield* open(op, format, f => new DecompressionStream(f));
  return yield* Result.try(() => run(stream, copy(bytes)), cause => new DecompressError({
    format,
    message: `${op}: invalid ${format} data`,
    cause,
  }));
});
