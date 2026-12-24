import { defineReader } from "../reader.ts";
import { qr } from "../wasm/qr-reader/index.ts";

/**
 * Options for reading with {@link qrReader}.
 * @category configuration
 */
export interface ReadOptions {
  /** Retry effort: 1 (the default) does only mandatory work, `Infinity` tries every hypothesis. */
  readonly effort?: number;
  /** Milliseconds for optional retries. Defaults to one 60 FPS frame, right for camera frames. */
  readonly timeLimit?: number;
}

/** Character sets by ECI number (ISO/IEC 18004 7.4.3.2). A code that needs any other is not read. */
const ECI: Readonly<Record<number, string>> = {
  1: "iso-8859-1", 2: "ibm437", 3: "iso-8859-1", 4: "iso-8859-2", 5: "iso-8859-3", 6: "iso-8859-4", 7: "iso-8859-5",
  8: "iso-8859-6", 9: "iso-8859-7", 10: "iso-8859-8", 11: "iso-8859-9", 13: "iso-8859-11", 15: "iso-8859-13",
  16: "iso-8859-14", 17: "iso-8859-15", 18: "iso-8859-16", 20: "shift-jis", 21: "windows-1250", 22: "windows-1251",
  23: "windows-1252", 24: "windows-1256", 25: "utf-16be", 26: "utf-8", 28: "big5", 29: "gbk", 30: "euc-kr",
};

/**
 * The decoders this runtime has, made on first use, and their ECI numbers as bits. Native
 * `TextDecoder`, not `Utf8` from stdx: stdx has no legacy encodings, and one bad byte in a scanned
 * code must not lose the rest of the text.
 */
let charsets: { readonly bits: number; readonly decoders: ReadonlyMap<number, TextDecoder> } | undefined;

function loadCharsets() {
  const decoders = new Map<number, TextDecoder>();
  let bits = 0;
  for (const [key, label] of Object.entries(ECI)) {
    try {
      decoders.set(+key, new TextDecoder(label));
      bits |= 1 << +key;
    } catch {
      // Not in this runtime (ibm437 is in none): the module treats such a code as unreadable.
    }
  }
  return { bits, decoders };
}

/** Segments of [ECI number, length (2 bytes, little-endian), bytes]. */
function decodeSegments(bytes: Uint8Array, decoders: ReadonlyMap<number, TextDecoder>): string {
  let text = "";
  for (let at = 0; at < bytes.length;) {
    const start = at + 3;
    const end = start + bytes[at + 1]! + 256 * bytes[at + 2]!;
    text += decoders.get(bytes[at]!)!.decode(bytes.subarray(start, end));
    at = end;
  }
  return text;
}

/**
 * Load the QR code reader. Reading is synchronous and returns the first code in the image, light on
 * dark ones included. For photos and uploads pass `{ effort: Infinity, timeLimit: Infinity }`.
 * Images rendered at 1 px per module are too small; scale them up at least 2x.
 *
 * The WebAssembly module is compiled once and kept.
 *
 * @example
 * ```ts
 * import { qrReader } from "@d4ario0/barcode/qr";
 *
 * declare const image: ImageData;
 * const reader = await qrReader();
 * if (reader.ok) reader.value.read(image, { effort: Infinity, timeLimit: Infinity }).map(console.log);
 * ```
 * @category reading
 */
export const qrReader = /* @__PURE__ */ defineReader("qr_code", "qrReader", qr, (wasm, { effort = 1, timeLimit = 1000 / 60 }: ReadOptions = {}) => {
  const { bits, decoders } = (charsets ??= loadCharsets());
  const start = Date.now(); // the module has no clock, so the retries are counted and timed here
  let length = wasm.read(bits);
  for (let retries = effort - 1; length === -2 && retries > 0; retries--) {
    if (timeLimit !== Infinity && Date.now() - start >= timeLimit) break;
    length = wasm.retry();
  }
  return length < 0 ? undefined : decodeSegments(new Uint8Array(wasm.memory.buffer, wasm.output(), length), decoders);
});
