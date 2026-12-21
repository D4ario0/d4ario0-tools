/**
 * Read and write ASN.1 elements with one-byte tags. Reading checks DER length and primitive rules
 * by default. Opt into BER for older PKCS#12 containers. The caller is responsible for the schema
 * of the enclosing format. To write, describe the value with `Asn1` and call {@link encode}.
 *
 * Parsing is bounded: nesting is limited to 32 levels and a single input to 65,536 elements. Errors are {@link MalformedDer} values
 * with the byte offset of the problem.
 *
 * @example
 * ```ts
 * import { Asn1, Der } from "@d4ario0/pki";
 *
 * const bytes = Der.encode(Asn1.integer(128)).getOrThrow();
 * Der.parse(bytes).flatMap(Der.integer); // Ok(128n)
 * ```
 * @module
 */
import * as Utf16 from "@d4ario0/stdx/Encoding/Utf16";
import * as Utf8 from "@d4ario0/stdx/Encoding/Utf8";
import * as Str from "@d4ario0/stdx/Str";
import * as Bytes from "@d4ario0/stdx/Bytes";
import * as Num from "@d4ario0/stdx/Num";
import { Result } from "@d4ario0/stdx/Result";
import { TaggedError } from "@d4ario0/stdx/Data/TaggedErrors";
import type { Value } from "./Asn1.ts";

/**
 * The input is not valid DER (or BER, when enabled), or an element has an unexpected type.
 * @category errors
 */
export class MalformedDer extends TaggedError("Der.MalformedDer")<{
  message: string;
  /** Byte offset relative to the input view. */
  offset: number;
}> {}

type Decoded<T> = Result<T, MalformedDer>;
const invalid = (offset: number, message: string) => Result.error(new MalformedDer({ offset, message }));
const nested = Symbol("children");

/** Byte views borrow the input buffer. Keep it unchanged while using the tree. */
export interface Element {
  /** The single identifier byte, e.g. `0x30` for SEQUENCE or `0xa0` for context-specific [0]. */
  readonly tag: number;
  /** Byte offset of the header relative to the parsed input. */
  readonly offset: number;
  /** Complete encoding, including the end marker for indefinite lengths. */
  readonly raw: Uint8Array;
  /** Value bytes without the header or end marker. */
  readonly content: Uint8Array;
  /** Parsed children, read through {@link children}. */
  readonly [nested]: readonly Element[] | undefined;
}

/** Parser options. */
export interface Options {
  /**
   * `"der"` (default) rejects non-minimal lengths, non-canonical booleans and indefinite
   * lengths. `"ber"` accepts them, plus constructed OCTET STRINGs, for older PKCS#12 files.
   */
  readonly encoding?: "der" | "ber";
}

/**
 * Decode one complete element, including all constructed children.
 *
 * @param bytes - The encoding. Trailing bytes after the element are rejected.
 * @param options - Choose BER for legacy containers. DER by default.
 * @returns The root element, whose byte views borrow `bytes`, or a MalformedDer error.
 * @example
 * ```ts
 * Der.parse(Uint8Array.of(0x02, 0x01, 0x05)).flatMap(Der.integer); // Ok(5n)
 * ```
 * @category parsing
 */
export function parse(bytes: Uint8Array, options: Options = {}): Decoded<Element> {
  const ber = options.encoding === "ber";
  let count = 0;

  function read(start: number, limit: number, depth: number): Decoded<Element> {
    if (depth > 32) return invalid(start, "Nesting exceeds 32 levels");
    if (++count > 65_536) return invalid(start, "Too many elements");
    if (limit - start < 2) return invalid(start, "Truncated header");
    const tag = bytes[start];
    if ((tag & 31) === 31) return invalid(start, "High tag numbers are unsupported");
    const constructed = (tag & 32) !== 0;
    if ((tag & 192) === 0) {
      const type = tag & 31;
      if (type === 0 || type === 15) return invalid(start, "Unexpected or reserved universal tag");
      const container = type === 16 || type === 17 || type === 8 || type === 11 || type === 29;
      if (constructed !== container && !(ber && tag === 0x24))
        return invalid(start, "Invalid primitive or constructed form");
    }

    let pos = start + 2;
    let length = bytes[start + 1];
    const indefinite = length === 0x80;
    if (indefinite) {
      if (!ber || !constructed) return invalid(start, "Indefinite length requires constructed BER");
    } else if (length > 0x80) {
      const size = length & 127;
      if (size === 127 || size > limit - pos) return invalid(start, "Invalid length header");
      if (!ber && bytes[pos] === 0) return invalid(pos, "Leading zero in length");
      length = 0;
      for (let i = 0; i < size; i++) {
        length = length * 256 + bytes[pos++];
        if (length > limit - pos) return invalid(start, "Length exceeds enclosing element");
      }
      if (!ber && length < 128) return invalid(start, "Non-minimal length");
    }

    const body = pos;
    const end = indefinite ? limit : body + length;
    if (end > limit) return invalid(start, "Truncated content");
    const parts: Element[] | undefined = constructed ? [] : undefined;
    if (parts) {
      while (pos < end) {
        if (indefinite && pos + 1 < end && bytes[pos] === 0 && bytes[pos + 1] === 0) break;
        const child = read(pos, end, depth + 1);
        if (!child.ok) return child;
        if (tag === 0x24 && child.value.tag !== 4 && child.value.tag !== 0x24)
          return invalid(pos, "Expected OCTET STRING fragment");
        parts.push(child.value);
        pos += child.value.raw.length;
      }
      if (indefinite && pos === end) return invalid(pos, "Missing end-of-contents marker");
    } else {
      pos = end;
    }
    const content = bytes.subarray(body, pos);
    const problem = primitiveError(tag, content, ber);
    if (problem) return invalid(body, problem);
    const raw = bytes.subarray(start, pos + (indefinite ? 2 : 0));
    return Result.ok({ tag, offset: start, raw, content, [nested]: parts });
  }

  const root = read(0, bytes.length, 0);
  if (!root.ok) return root;
  const end = root.value.raw.length;
  return end === bytes.length ? root : invalid(end, "Trailing data");
}

function primitiveError(tag: number, value: Uint8Array, ber: boolean): string | undefined {
  const first = value[0];
  switch (tag) {
    case 1:
      if (value.length !== 1 || (!ber && first !== 0 && first !== 255)) return "Invalid BOOLEAN";
      break;
    case 2:
    case 10:
      if (!value.length || (value.length > 1 &&
        ((first === 0 && value[1] < 128) || (first === 255 && value[1] >= 128))))
        return "Empty or non-minimal integer";
      break;
    case 3:
      if (!value.length || first > 7 || (value.length === 1 && first !== 0) ||
        (!ber && (value[value.length - 1] & ((1 << first) - 1)) !== 0)) return "Invalid BIT STRING";
      break;
    case 5:
      if (value.length) return "Expected empty NULL";
      break;
    case 6: {
      if (!value.length || value.length > 4096) return "Invalid OID length";
      let size = 0;
      for (const byte of value) {
        if (!size && byte === 128) return "Non-minimal OID component";
        if (++size > 128) return "OID component too large";
        if (byte < 128) size = 0;
      }
      if (size) return "Truncated OID component";
    }
  }
}

/**
 * Direct children, already checked against the parent's byte boundaries.
 *
 * @returns The children in order, or a MalformedDer error for a primitive element.
 * @example
 * ```ts
 * const root = Der.parse(Uint8Array.of(0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x02)).getOrThrow();
 * Der.children(root).map(items => items.length); // Ok(2)
 * ```
 * @category inspection
 */
export function children(element: Element): Decoded<readonly Element[]> {
  const parts = element[nested];
  return parts ? Result.ok(parts) : invalid(element.offset, "Expected a constructed element");
}

/**
 * Unwrap one context-specific EXPLICIT field by tag number, e.g. 0 for [0].
 * IMPLICIT fields have no wrapper, so read their `content` directly instead.
 *
 * @param tag - Tag number from 0 to 30.
 * @returns The single wrapped element, or a MalformedDer error when the tag differs or the
 *   wrapper does not hold exactly one element.
 * @example
 * ```ts
 * // [0] EXPLICIT INTEGER 2, as in a certificate version.
 * const field = Der.parse(Uint8Array.of(0xa0, 0x03, 0x02, 0x01, 0x02)).getOrThrow();
 * Der.explicit(field, 0).flatMap(Der.integer); // Ok(2n)
 * ```
 * @category inspection
 */
export function explicit(element: Element, tag: number): Decoded<Element> {
  const parts = element[nested];
  if (!contextTag(tag) || element.tag !== 0xa0 + tag || parts?.length !== 1)
    return invalid(element.offset, "Expected a single explicitly tagged value");
  return Result.ok(parts[0]);
}

/**
 * Decode a signed, two's-complement INTEGER without losing precision.
 * Values up to 16 KiB of content are accepted. Use {@link unsigned} for key material.
 *
 * @returns The value as a bigint, or a MalformedDer error when the element is not an INTEGER.
 * @example
 * ```ts
 * Der.parse(Uint8Array.of(0x02, 0x01, 0xff)).flatMap(Der.integer); // Ok(-1n)
 * ```
 * @category inspection
 */
export function integer(element: Element): Decoded<bigint> {
  const { tag, content, offset } = element;
  if (tag !== 2) return invalid(offset, "Expected INTEGER");
  if (content.length > 16_384) return invalid(offset, "INTEGER too large for bigint conversion");
  let value = content[0] >= 128 ? -1n : 0n;
  for (const byte of content) value = (value << 8n) | BigInt(byte);
  return Result.ok(value);
}

/**
 * Magnitude bytes of a nonnegative INTEGER, removing only a sign padding byte.
 *
 * @returns A view into the input buffer, or a MalformedDer error for negative values or other types.
 * @example
 * ```ts
 * Der.parse(Uint8Array.of(0x02, 0x02, 0x00, 0x80)).flatMap(Der.unsigned); // Ok(Uint8Array [0x80])
 * ```
 * @category inspection
 */
export function unsigned(element: Element): Decoded<Uint8Array> {
  const { tag, content, offset } = element;
  if (tag !== 2 || content[0] >= 128) return invalid(offset, "Expected a nonnegative INTEGER");
  return Result.ok(content.length > 1 && content[0] === 0 ? content.subarray(1) : content);
}

/**
 * Decode an OBJECT IDENTIFIER, including multi-byte first subidentifiers.
 *
 * @returns Dotted decimal text such as `"1.2.840.113549.1.1.1"`, or a MalformedDer error.
 * @example
 * ```ts
 * Der.parse(Uint8Array.of(0x06, 0x03, 0x55, 0x04, 0x03)).flatMap(Der.oid); // Ok("2.5.4.3"), commonName
 * ```
 * @category inspection
 */
export function oid(element: Element): Decoded<string> {
  if (element.tag !== 6) return invalid(element.offset, "Expected OBJECT IDENTIFIER");
  const arcs: bigint[] = [];
  let value = 0n;
  for (const byte of element.content) {
    value = (value << 7n) | BigInt(byte & 127);
    if (byte >= 128) continue;
    if (!arcs.length) {
      const first = value < 40n ? 0n : value < 80n ? 1n : 2n;
      arcs.push(first);
      value -= first * 40n;
    }
    arcs.push(value);
    value = 0n;
  }
  return Result.ok(arcs.join("."));
}

/**
 * Read an OCTET STRING. Constructed BER fragments are joined in one allocation.
 *
 * @returns A view into the input for a primitive string, a new array for a constructed one,
 *   or a MalformedDer error for other types.
 * @example
 * ```ts
 * Der.parse(Uint8Array.of(0x04, 0x02, 0xca, 0xfe)).flatMap(Der.octets); // Ok(Uint8Array [0xca, 0xfe])
 * ```
 * @category inspection
 */
export function octets(element: Element): Decoded<Uint8Array> {
  if (element.tag === 4) return Result.ok(element.content);
  if (element.tag !== 0x24) return invalid(element.offset, "Expected OCTET STRING");
  const fragments: Uint8Array[] = [];
  let size = 0;
  function collect(part: Element) {
    if (part.tag === 4) {
      fragments.push(part.content);
      size += part.content.length;
    } else {
      part[nested]?.forEach(collect);
    }
  }
  collect(element);
  const result = new Uint8Array(size);
  let offset = 0;
  for (const fragment of fragments) {
    result.set(fragment, offset);
    offset += fragment.length;
  }
  return Result.ok(result);
}

/**
 * Read primitive BIT STRING payload bytes and the count of unused trailing bits.
 *
 * @returns The payload as a view into the input and the 0–7 unused bits in its last byte,
 *   or a MalformedDer error for other types.
 * @example
 * ```ts
 * Der.parse(Uint8Array.of(0x03, 0x02, 0x07, 0x80)).flatMap(Der.bitString); // Ok({ bytes: [0x80], unusedBits: 7 })
 * ```
 * @category inspection
 */
export function bitString(element: Element): Decoded<{ bytes: Uint8Array; unusedBits: number }> {
  if (element.tag !== 3) return invalid(element.offset, "Expected BIT STRING");
  return Result.ok({ bytes: element.content.subarray(1), unusedBits: element.content[0] });
}

/**
 * `Der.encode` was given a value that has no valid DER encoding.
 * @category errors
 */
export class InvalidValue extends TaggedError("Der.InvalidValue")<{
  message: string;
  /** Where the value sits in the tree: `$` is the root and `$[1].value` the inner value of its second item. */
  path: string;
}> {}

type Encoded = Result<Uint8Array, InvalidValue>;

// Collections can exceed the runtime argument limit for Bytes.concat(...parts).
function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

/** Tag, minimal definite length and content. */
function tlv(tag: number, content: Uint8Array): Uint8Array {
  if (content.length < 128) return Bytes.concat(Uint8Array.of(tag, content.length), content);
  const size: number[] = [];
  for (let n = content.length; n > 0; n = Math.floor(n / 256)) size.unshift(n % 256);
  return Bytes.concat(Uint8Array.of(tag, 0x80 | size.length, ...size), content);
}

/** Minimal two's complement: stop once the remaining value is only sign extension. */
function signed(value: bigint): Uint8Array {
  const bytes: number[] = [];
  let n = value;
  do {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  } while (!(n === 0n && bytes[0] < 128) && !(n === -1n && bytes[0] >= 128));
  return Uint8Array.from(bytes);
}

function magnitude(bytes: Uint8Array): Uint8Array {
  let start = 0;
  while (start < bytes.length && bytes[start] === 0) start++;
  const digits = bytes.subarray(start);
  if (!digits.length) return Uint8Array.of(0);
  return digits[0] >= 128 ? Bytes.concat(Uint8Array.of(0), digits) : digits;
}

function integerContent(value: bigint | number | Uint8Array): Uint8Array | string {
  if (value instanceof Uint8Array) return magnitude(value);
  if (typeof value === "bigint") return signed(value);
  return Num.isSafeInteger(value) ? signed(BigInt(value)) : "Expected a safe integer, a bigint or magnitude bytes";
}

const arc = /^(0|[1-9][0-9]*)$/;

function oidContent(text: string): Uint8Array | string {
  const arcs = text.length <= 16_384 ? text.split(".") : [];
  if (arcs.length < 2 || !arcs.every(part => arc.test(part)))
    return "Expected an OID in dotted decimal with at least two arcs";
  const [first, second, ...rest] = arcs.map(BigInt);
  if (first > 2n || (first < 2n && second >= 40n)) return "Invalid first OID arcs";
  const bytes: number[] = [];
  for (const sub of [first * 40n + second, ...rest]) {
    const groups: number[] = [];
    for (let n = sub; ; n >>= 7n) {
      groups.unshift(Number(n & 127n) | (groups.length ? 128 : 0));
      if (n < 128n) break;
    }
    // Match the reader's limits so every encoded OID can be read back.
    if (groups.length > 128) return "OID component too large";
    bytes.push(...groups);
  }
  return bytes.length > 4096 ? "OID too long" : Uint8Array.from(bytes);
}

const charsets: Record<string, [tag: number, valid: RegExp]> = {
  printable: [19, /^[A-Za-z0-9 '()+,\-./:=?]*$/],
  ia5: [22, /^[\x00-\x7f]*$/],
  numeric: [18, /^[0-9 ]*$/],
};

function stringElement(kind: string, value: string): Uint8Array | string {
  if (kind === "utf8")
    return Str.isWellFormed(value) ? tlv(12, Utf8.encode(value)) : "UTF8String contains a lone surrogate";
  if (kind === "bmp") {
    if (/[\uD800-\uDFFF]/.test(value)) return "BMPString cannot hold characters outside the Basic Multilingual Plane";
    return tlv(30, Utf16.encode(value, { endian: "be" }));
  }
  const charset = charsets[kind];
  if (!charset) return "Unknown string type";
  const [tag, valid] = charset;
  // Every charset is ASCII, where UTF-8 and the string's own bytes agree.
  return valid.test(value) ? tlv(tag, Utf8.encode(value)) : `Invalid ${kind} string character`;
}

function timeElement(kind: "utc" | "generalized", value: Date | number): Uint8Array | string {
  const ms = typeof value === "number" ? value * 1000 : value instanceof Date ? value.getTime() : NaN;
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime()) || ms % 1000 !== 0) return "Expected a valid time in whole seconds";
  const year = date.getUTCFullYear();
  if (kind === "utc" ? year < 1950 || year > 2049 : year < 0 || year > 9999)
    return kind === "utc" ? "UTCTime covers 1950 to 2049" : "GeneralizedTime covers years 0 to 9999";
  const two = (n: number) => String(n).padStart(2, "0");
  const text = (kind === "utc" ? two(year % 100) : String(year).padStart(4, "0")) +
    two(date.getUTCMonth() + 1) + two(date.getUTCDate()) +
    two(date.getUTCHours()) + two(date.getUTCMinutes()) + two(date.getUTCSeconds()) + "Z";
  return tlv(kind === "utc" ? 23 : 24, Utf8.encode(text));
}

/** X.690 11.6: compare encodings as octet strings, padding the shorter one with trailing zeros. */
function canonical(a: Uint8Array, b: Uint8Array) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

const isBytes = (input: unknown): input is Uint8Array => input instanceof Uint8Array;
const contextTag = (tag: number) => Num.isSafeInteger(tag) && Num.isBetween(tag, { min: 0, max: 30 });

/**
 * Encode a value built with `Asn1` as DER: minimal lengths and integers, sorted SETs, canonical
 * booleans and times. The whole tree is checked first, so nothing is written for an invalid value.
 *
 * @param value - The root value. Nesting is limited to 32 levels, like {@link parse}.
 * @returns The encoding, or an InvalidValue naming the first problem and where it is.
 * @example
 * ```ts
 * Der.encode(Asn1.integer(128)); // Ok(02 02 00 80)
 * Der.encode(Asn1.oid("2.5.4.3")); // Ok(06 03 55 04 03)
 * Der.encode(Asn1.utcTime(Date.UTC(2050, 0, 1) / 1000)); // Err(InvalidValue: UTCTime covers 1950 to 2049)
 * ```
 * @category conversion
 */
export function encode(value: Value): Result<Uint8Array<ArrayBuffer>, InvalidValue> {
  function fail(path: string, message: string): Encoded {
    return Result.error(new InvalidValue({ path, message }));
  }
  const checked = (path: string, result: Uint8Array | string): Encoded =>
    typeof result === "string" ? fail(path, result) : Result.ok(result);

  function write(node: Value, path: string, depth: number): Encoded {
    if (depth > 32) return fail(path, "Nesting exceeds 32 levels");
    switch (node?.type) {
      case "boolean":
        return Result.ok(Uint8Array.of(1, 1, node.value ? 0xff : 0));
      case "integer":
      case "enumerated":
        return checked(path, integerContent(node.value)).map(content => tlv(node.type === "integer" ? 2 : 10, content));
      case "bitString": {
        const { bytes: data, unusedBits } = node;
        if (!isBytes(data)) return fail(path, "Expected bytes");
        if (!Num.isSafeInteger(unusedBits) || !Num.isBetween(unusedBits, { min: 0, max: 7 }) || (!data.length && unusedBits))
          return fail(path, "Unused bits must be 0 to 7, and 0 for an empty BIT STRING");
        if (data.length && data[data.length - 1] & ((1 << unusedBits) - 1))
          return fail(path, "DER requires the unused bits to be zero");
        return Result.ok(tlv(3, Bytes.concat(Uint8Array.of(unusedBits), data)));
      }
      case "octetString":
        return isBytes(node.bytes) ? Result.ok(tlv(4, node.bytes)) : fail(path, "Expected bytes");
      case "null":
        return Result.ok(Uint8Array.of(5, 0));
      case "oid":
        return checked(path, oidContent(String(node.value))).map(content => tlv(6, content));
      case "string":
        return checked(path, stringElement(node.kind, String(node.value)));
      case "time":
        return checked(path, timeElement(node.kind, node.value));
      case "sequence":
      case "set": {
        const parts: Uint8Array[] = [];
        for (const [i, item] of node.items.entries()) {
          const part = write(item, `${path}[${i}]`, depth + 1);
          if (!part.ok) return part;
          parts.push(part.value);
        }
        if (node.type === "set") parts.sort(canonical);
        return Result.ok(tlv(node.type === "set" ? 0x31 : 0x30, concat(parts)));
      }
      case "explicit":
        if (!contextTag(node.tag)) return fail(path, "Context tags are 0 to 30");
        return write(node.value, path + ".value", depth + 1).map(inner => tlv(0xa0 + node.tag, inner));
      case "implicit":
        if (!contextTag(node.tag)) return fail(path, "Context tags are 0 to 30");
        return write(node.value, path + ".value", depth + 1).map(inner => {
          const retagged = new Uint8Array(inner);
          retagged[0] = 0x80 | (inner[0] & 0x20) | node.tag;
          return retagged;
        });
      case "raw": {
        if (!isBytes(node.bytes)) return fail(path, "Expected bytes");
        const parsed = parse(node.bytes);
        return parsed.ok ? Result.ok(node.bytes) : fail(path, "Expected one DER element: " + parsed.error.message);
      }
      default:
        return fail(path, "Unknown ASN.1 value");
    }
  }

  // Copy so the result never aliases an input buffer, such as a single raw element.
  return write(value, "$", 0).map(encoded => new Uint8Array(encoded));
}
