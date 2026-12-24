/**
 * What every reader shares: the public types and errors, compiling a module once, and handing it
 * pixels. The modules are the Rust crates in pkgs/_wasm-helpers.
 */
import * as Base64 from "@d4ario0/stdx/base64";
import { Result, type AsyncResult } from "@d4ario0/stdx/result";
import { TaggedError, isError } from "@d4ario0/stdx/tagged-errors";

/**
 * Formats this package reads, named as in the `BarcodeDetector` spec.
 * @category types
 */
export type ReadableFormat = "qr_code" | "code_128" | "ean_13" | "ean_8" | "upc_a";

/**
 * Pixels in the shape of `ImageData`: RGBA (or RGB) bytes, row-major, up to 4096 x 4096. Alpha is ignored.
 * @category types
 */
export interface Image {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array | Uint8ClampedArray;
}

/**
 * No code of this format was found, or it could not be read. In a camera loop, treat this as a frame miss.
 * @category errors
 */
export class NotFound extends /* @__PURE__ */ TaggedError("Barcode.NotFound")<{
  format: ReadableFormat;
  message: string;
}> {}

/**
 * The image is malformed: zero or huge dimensions, or `data` does not match `width * height`.
 * @category errors
 */
export class InvalidImage extends /* @__PURE__ */ TaggedError("Barcode.InvalidImage")<{ message: string }> {}

/**
 * The reader cannot be loaded. The runtime refuses to compile its WebAssembly: a content security policy without
 * `wasm-unsafe-eval`, or Cloudflare Workers, where you pass a precompiled `module` instead. Or, for a reader from `@d4ario0/barcode/lazy`, its
 * download failed.
 * @category errors
 */
export class Unsupported extends /* @__PURE__ */ TaggedError("Barcode.Unsupported")<{
  format: ReadableFormat;
  message: string;
  cause: unknown;
}> {}

/**
 * Reads codes of one format from pixels.
 * @category types
 */
export interface ImageReader<Format extends ReadableFormat = ReadableFormat, Options = unknown> {
  readonly format: Format;
  /** The text of one code in the image. */
  read(image: Image, options?: Options): Result<string, NotFound | InvalidImage>;
  /** The same for frame loops, where a miss is the normal case: `undefined` instead of an error. */
  scan(image: Image, options?: Options): string | undefined;
}

/**
 * Options for loading a reader.
 * @category configuration
 */
export interface LoadOptions {
  /** A compiled module to use instead of the built-in one, where compiling at runtime is not allowed. */
  readonly module?: WebAssembly.Module;
}

/**
 * Loads a reader. `format` tells what it reads without loading it.
 * @category types
 */
export interface ReaderLoader<Format extends ReadableFormat = ReadableFormat, Options = unknown> {
  (options?: LoadOptions): AsyncResult<ImageReader<Format, Options>, Unsupported>;
  readonly format: Format;
}

/** What `shared/pixels.rs` exports, and the output buffer every crate has. */
export interface PixelExports {
  readonly memory: WebAssembly.Memory;
  chunk(): number;
  begin(width: number, height: number, bytesPerPixel: number): number;
  push(length: number): number;
  output(): number;
}

/** A module's exports, compiled at most once. Formats that share a module share one of these. */
export type Load<Exports> = (module?: WebAssembly.Module) => Promise<Exports>;

export const wasmModule = <Exports extends PixelExports>(base64: string): Load<Exports> => {
  const instantiate = async (module: WebAssembly.Module) => (await WebAssembly.instantiate(module, {})).exports as unknown as Exports;
  let loaded: Promise<Exports> | undefined;
  return module => module
    ? instantiate(module)
    : (loaded ??= (async () => instantiate(await WebAssembly.compile(Base64.decode(base64).getOrThrow())))());
};

/** Same as `MAX_SIDE` and `CHUNK` in shared/pixels.rs, which checks them again. */
const MAX_SIDE = 4096;
const CHUNK = 49_152;

/** Copy an image into the module. Returns what is wrong with it, if anything. */
function send(wasm: PixelExports, { width, height, data }: Image): string | undefined {
  const side = (n: number) => Number.isInteger(n) && n >= 1 && n <= MAX_SIDE;
  if (!side(width) || !side(height)) return `width and height must be integers from 1 to ${MAX_SIDE}, got ${width}x${height}`;
  if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) return "data must be a Uint8Array or Uint8ClampedArray";
  const step = data.length / (width * height);
  if (step !== 3 && step !== 4) return `data must have ${3 * width * height} or ${4 * width * height} bytes, got ${data.length}`;
  if (!wasm.begin(width, height, step)) return `not enough memory for ${width}x${height} pixels`;
  const chunk = new Uint8Array(wasm.memory.buffer, wasm.chunk(), CHUNK); // after begin, which may move the memory
  for (let at = 0; at < data.length; at += CHUNK) {
    const piece = data.subarray(at, at + CHUNK);
    chunk.set(piece);
    wasm.push(piece.length);
  }
  return undefined;
}

/**
 * Make the function that loads a reader. `scan` looks for a code in the image the module holds and
 * returns its text, or `undefined`.
 */
export const defineReader = <Format extends ReadableFormat, Exports extends PixelExports, Options = undefined>(
  format: Format,
  name: string,
  load: Load<Exports>,
  scan: (wasm: Exports, options: Options | undefined) => string | undefined,
): ReaderLoader<Format, Options> => Object.assign(
  Result.fn(name)(async function* ({ module }: LoadOptions = {}) {
    const wasm = yield* Result.try(() => load(module), cause => new Unsupported({
      format, message: `${name}: cannot load WebAssembly here: ${isError(cause) ? cause.message : String(cause)}`, cause,
    }));
    const reader: ImageReader<Format, Options> = {
      format,
      read: (image, options) => {
        const problem = send(wasm, image);
        if (problem !== undefined) return Result.error(new InvalidImage({ message: `${name}: ${problem}` }));
        const text = scan(wasm, options);
        return text === undefined ? Result.error(new NotFound({ format, message: `${name}: no code found` })) : Result.ok(text);
      },
      scan: (image, options) => send(wasm, image) === undefined ? scan(wasm, options) : undefined,
    };
    return reader;
  }),
  { format },
);

/** The ASCII text of `length` bytes the module wrote to its output, or `undefined` if there is none. */
export const ascii = (wasm: PixelExports, length: number): string | undefined =>
  length > 0 ? String.fromCharCode(...new Uint8Array(wasm.memory.buffer, wasm.output(), length)) : undefined;
