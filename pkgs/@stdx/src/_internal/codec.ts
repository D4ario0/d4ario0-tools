// Uint8Array base64/hex (TC39 "Uint8Array to/from base64"). Uses the native methods when the
// runtime has them and falls back to an implementation of the same semantics otherwise, so
// Base64, Hex and Bytes run on runtimes that predate the proposal.

type Alphabet = "base64" | "base64url";
type FromBase64Options = { alphabet?: Alphabet; lastChunkHandling?: "loose" | "strict" };
type ToBase64Options = { alphabet?: Alphabet; omitPadding?: boolean };

interface NativeCtor {
  fromBase64?: (s: string, o?: FromBase64Options) => Uint8Array<ArrayBuffer>;
  fromHex?: (s: string) => Uint8Array<ArrayBuffer>;
}
interface NativeProto {
  toBase64?: (this: Uint8Array, o?: ToBase64Options) => string;
  toHex?: (this: Uint8Array) => string;
}
const ctor = Uint8Array as unknown as NativeCtor;
const proto = Uint8Array.prototype as unknown as NativeProto;

const STD = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const decodeTable = (chars: string) => {
  const table = new Int8Array(128).fill(-1);
  for (let i = 0; i < 64; i++) table[chars.charCodeAt(i)] = i;
  return table;
};
const STD_TABLE = /* @__PURE__ */ decodeTable(STD);
const URL_TABLE = /* @__PURE__ */ decodeTable(URL);
const HEX = "0123456789abcdef";

const isSpace = (c: number) => c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d || c === 0x20;
const fail = (message: string): never => { throw new SyntaxError(message); };

export function encodeBase64Fallback(bytes: Uint8Array, options?: ToBase64Options): string {
  const chars = options?.alphabet === "base64url" ? URL : STD;
  const pad = !options?.omitPadding;
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += chars[n >> 18]! + chars[(n >> 12) & 63]! + chars[(n >> 6) & 63]! + chars[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += chars[n >> 18]! + chars[(n >> 12) & 63]! + (pad ? "==" : "");
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += chars[n >> 18]! + chars[(n >> 12) & 63]! + chars[(n >> 6) & 63]! + (pad ? "=" : "");
  }
  return out;
}

export function decodeBase64Fallback(text: string, options?: FromBase64Options): Uint8Array<ArrayBuffer> {
  const table = options?.alphabet === "base64url" ? URL_TABLE : STD_TABLE;
  const strict = options?.lastChunkHandling === "strict";
  const out: number[] = [];
  const chunk: number[] = [];
  let i = 0;
  for (; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (isSpace(c)) continue;
    if (c === 0x3d) break; // "="
    const v = c < 128 ? table[c]! : -1;
    if (v < 0) fail("Invalid base64 character");
    chunk.push(v);
    if (chunk.length === 4) {
      const n = (chunk[0]! << 18) | (chunk[1]! << 12) | (chunk[2]! << 6) | chunk[3]!;
      out.push(n >> 16, (n >> 8) & 255, n & 255);
      chunk.length = 0;
    }
  }
  const padded = i < text.length;
  if (padded) {
    // Padding is only valid after 2 or 3 characters of the final chunk.
    if (chunk.length < 2) fail("Unexpected padding");
    let needed = chunk.length === 2 ? 2 : 1;
    for (; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (isSpace(c)) continue;
      if (c !== 0x3d || needed === 0) fail("Unexpected character after padding");
      needed--;
    }
    if (needed > 0) fail("Incomplete padding");
  } else if (chunk.length === 1) {
    fail("Incomplete base64 chunk");
  } else if (chunk.length > 1 && strict) {
    fail("Missing padding");
  }
  if (chunk.length === 2) {
    if (strict && (chunk[1]! & 15) !== 0) fail("Nonzero padding bits");
    out.push((chunk[0]! << 2) | (chunk[1]! >> 4));
  } else if (chunk.length === 3) {
    if (strict && (chunk[2]! & 3) !== 0) fail("Nonzero padding bits");
    const n = (chunk[0]! << 18) | (chunk[1]! << 12) | (chunk[2]! << 6);
    out.push(n >> 16, (n >> 8) & 255);
  }
  return new Uint8Array(out);
}

export function encodeHexFallback(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += HEX[b >> 4]! + HEX[b & 15]!;
  return out;
}

const hexValue = (c: number) =>
  c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x61 && c <= 0x66 ? c - 0x57 : c >= 0x41 && c <= 0x46 ? c - 0x37 : -1;

export function decodeHexFallback(text: string): Uint8Array<ArrayBuffer> {
  if (text.length % 2) fail("Hex string must have an even length");
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) {
    const hi = hexValue(text.charCodeAt(2 * i));
    const lo = hexValue(text.charCodeAt(2 * i + 1));
    if (hi < 0 || lo < 0) fail("Invalid hex character");
    out[i] = (hi << 4) | lo;
  }
  return out;
}

export const encodeBase64 = (bytes: Uint8Array, options?: ToBase64Options): string =>
  proto.toBase64 ? proto.toBase64.call(bytes, options) : encodeBase64Fallback(bytes, options);

export const decodeBase64 = (text: string, options?: FromBase64Options): Uint8Array<ArrayBuffer> =>
  ctor.fromBase64 ? ctor.fromBase64(text, options) : decodeBase64Fallback(text, options);

export const encodeHex = (bytes: Uint8Array): string =>
  proto.toHex ? proto.toHex.call(bytes) : encodeHexFallback(bytes);

export const decodeHex = (text: string): Uint8Array<ArrayBuffer> =>
  ctor.fromHex ? ctor.fromHex(text) : decodeHexFallback(text);
