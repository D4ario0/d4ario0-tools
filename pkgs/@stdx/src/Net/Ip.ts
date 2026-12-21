/**
 * Parse, format and compare IPv4 and IPv6 addresses, convert network masks and test CIDR membership.
 * Addresses store bytes in network order.
 *
 * Parsing is strict: IPv4 needs four decimal parts without leading zeros, and IPv6 accepts one
 * `::` and an IPv4 tail, but no zone ID (`%eth0`). {@link format} writes the RFC 5952 canonical
 * form, so formatting a parsed address normalizes it.
 *
 * @example
 * ```ts
 * import { Ip } from "@d4ario0/stdx";
 *
 * const address = Ip.parse("2001:DB8:0:0:0:0:0:1").getOrThrow();
 * Ip.format(address); // "2001:db8::1"
 * Ip.contains(Ip.parseNetwork("2001:db8::/32").getOrThrow(), address); // true
 * ```
 * @module
 */
import { Result } from "../Result.ts";
import { NetError } from "./NetError.ts";

/** An IPv4 (4 bytes) or IPv6 (16 bytes) address. `bytes` is in network order. */
export interface Address {
  /** 4 or 6. */
  readonly version: 4 | 6;
  /** 4 or 16 bytes in network order. */
  readonly bytes: Uint8Array;
}

/** A CIDR network: an address with every bit after `prefix` zero. */
export interface Network {
  /** The network address, with every bit after the prefix zero. */
  readonly address: Address;
  /** Leading network bits: 0 to 32 for IPv4, 0 to 128 for IPv6. */
  readonly prefix: number;
}

const invalid = (message: string) => Result.error(new NetError({ kind: "InvalidAddress", message }));
const badNetwork = (message: string) => Result.error(new NetError({ kind: "InvalidNetwork", message }));

function ipv4(text: string): number[] | undefined {
  const parts = text.split(".");
  if (parts.length !== 4 || parts.some(part => !/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)) return undefined;
  return parts.map(Number);
}

function ipv6(text: string): number[] | undefined {
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const groups = (side: string) => side ? side.split(":") : [];
  let left = groups(halves[0]!);
  let right = halves.length === 2 ? groups(halves[1]!) : [];
  const last = halves.length === 2 ? right : left;
  let tail: number[] = [];
  if (last.at(-1)?.includes(".")) {
    const v4 = ipv4(last.at(-1)!);
    if (!v4) return undefined;
    tail = v4;
    if (halves.length === 2) right = right.slice(0, -1);
    else left = left.slice(0, -1);
  }
  const count = left.length + right.length + tail.length / 2;
  // "::" stands for at least one zero group (RFC 4291).
  if (halves.length === 1 ? count !== 8 : count > 7) return undefined;
  const all = [...left, ...Array<string>(8 - count).fill("0"), ...right];
  if (all.some(group => !/^[0-9a-fA-F]{1,4}$/.test(group))) return undefined;
  return [...all.flatMap(group => [parseInt(group, 16) >> 8, parseInt(group, 16) & 255]), ...tail];
}

/**
 * Parse an IPv4 or IPv6 address.
 *
 * @param text - Such as `"192.0.2.1"`, `"2001:db8::1"` or `"::ffff:192.0.2.1"`. At most 64 characters.
 * @returns The address, or a `NetError` with kind `InvalidAddress`.
 * @example
 * ```ts
 * Ip.parse("10.0.0.1").map(a => a.bytes); // Ok(Uint8Array [10, 0, 0, 1])
 * Ip.parse("010.0.0.1");                  // Error: leading zeros are ambiguous
 * ```
 * @category parsing
 */
export const parse: (text: string) => Result<Address, NetError> = /* @__PURE__ */ Result.fn(function* parse(text: string) {
  if (typeof text !== "string" || text.length > 64) return yield* invalid("Expected an IP address string");
  const bytes = text.includes(":") ? ipv6(text) : ipv4(text);
  if (!bytes) return yield* invalid("Invalid IP address: " + JSON.stringify(text));
  return { version: bytes.length === 4 ? 4 : 6, bytes: Uint8Array.from(bytes) } satisfies Address;
});

/**
 * Read an address from its 4 or 16 network-order bytes. The bytes are copied.
 *
 * @returns The address, or a `NetError` with kind `InvalidAddress` for any other length.
 * @example
 * ```ts
 * Ip.fromBytes(Uint8Array.of(192, 0, 2, 1)).map(Ip.format); // Ok("192.0.2.1")
 * ```
 * @category conversion
 */
export const fromBytes: (bytes: Uint8Array) => Result<Address, NetError> = /* @__PURE__ */ Result.fn(function* fromBytes(bytes: Uint8Array) {
  if (!(bytes instanceof Uint8Array) || (bytes.length !== 4 && bytes.length !== 16))
    return yield* invalid("Expected 4 or 16 address bytes");
  return { version: bytes.length === 4 ? 4 : 6, bytes: new Uint8Array(bytes) } satisfies Address;
});

/**
 * Write the canonical text form: dotted decimal for IPv4, and RFC 5952 for IPv6 (lowercase,
 * no leading zeros, the first longest run of two or more zero groups as `::`). IPv6 addresses
 * are never written with an IPv4 tail.
 *
 * @example
 * ```ts
 * Ip.format(Ip.parse("2001:0db8:0:0:1:0:0:1").getOrThrow()); // "2001:db8::1:0:0:1"
 * ```
 * @category conversion
 */
export function format(address: Address): string {
  const { bytes } = address;
  if (bytes.length === 4) return bytes.join(".");
  const groups = Array.from({ length: 8 }, (_, i) => (bytes[2 * i]! << 8) | bytes[2 * i + 1]!);
  let best = -1, bestLength = 1;
  for (let i = 0; i < 8;) {
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLength) [best, bestLength] = [i, j - i];
    i = j === i ? i + 1 : j;
  }
  const hex = groups.map(group => group.toString(16));
  if (best < 0) return hex.join(":");
  return hex.slice(0, best).join(":") + "::" + hex.slice(best + bestLength).join(":");
}

/**
 * Whether two addresses have the same version and bytes.
 * @example
 * ```ts
 * Ip.equals(Ip.parse("::1").getOrThrow(), Ip.parse("0:0::1").getOrThrow()); // true
 * ```
 * @category inspection
 */
export function equals(a: Address, b: Address): boolean {
  return a.bytes.length === b.bytes.length && a.bytes.every((byte, i) => byte === b.bytes[i]);
}

const bitsOf = (address: Address) => address.bytes.length * 8;

function hostBitsZero(bytes: Uint8Array, prefix: number) {
  for (let bit = prefix; bit < bytes.length * 8; bit++)
    if (bytes[bit >> 3]! & (0x80 >> (bit & 7))) return false;
  return true;
}

/**
 * Build a network from an address and prefix length.
 *
 * @returns The network, or a `NetError` with kind `InvalidNetwork` when the prefix is out of
 *   range or the address has bits set after the prefix, such as `10.0.0.1/8`.
 * @example
 * ```ts
 * Ip.network(Ip.parse("10.0.0.0").getOrThrow(), 8).map(Ip.formatNetwork); // Ok("10.0.0.0/8")
 * ```
 * @category construction
 */
export const network: (address: Address, prefix: number) => Result<Network, NetError> = /* @__PURE__ */ Result.fn(function* network(address: Address, prefix: number) {
  if (!Number.isSafeInteger(prefix) || prefix < 0 || prefix > bitsOf(address))
    return yield* badNetwork("Prefix out of range");
  if (!hostBitsZero(address.bytes, prefix)) return yield* badNetwork("Network address has host bits set");
  return { address, prefix };
});

/**
 * Parse CIDR notation such as `"10.0.0.0/8"` or `"2001:db8::/32"`. Host bits must be zero.
 *
 * @returns The network, or a `NetError`: `InvalidAddress` for the address part, `InvalidNetwork`
 *   for a missing, malformed or out-of-range prefix or host bits.
 * @example
 * ```ts
 * Ip.parseNetwork("192.0.2.0/24");  // Ok
 * Ip.parseNetwork("192.0.2.1/24");  // Error InvalidNetwork: host bits set
 * ```
 * @category parsing
 */
export const parseNetwork: (text: string) => Result<Network, NetError> = /* @__PURE__ */ Result.fn(function* parseNetwork(text: string) {
  if (typeof text !== "string") return yield* badNetwork("Expected a CIDR string");
  const slash = text.indexOf("/");
  if (slash < 0 || !/^(0|[1-9]\d{0,2})$/.test(text.slice(slash + 1))) return yield* badNetwork("Expected address/prefix");
  const address = yield* parse(text.slice(0, slash));
  return yield* network(address, Number(text.slice(slash + 1)));
});

/**
 * Write CIDR notation, such as `"10.0.0.0/8"`.
 * @example
 * ```ts
 * Ip.formatNetwork(Ip.parseNetwork("2001:DB8::/32").getOrThrow()); // "2001:db8::/32"
 * ```
 * @category conversion
 */
export function formatNetwork(value: Network): string {
  return format(value.address) + "/" + value.prefix;
}

/**
 * Read a network from an address followed by a contiguous netmask, the 8 or 32-byte form of
 * X.509 name constraints.
 *
 * @returns The network, or a `NetError` with kind `InvalidNetwork` for another length, a
 *   non-contiguous mask or host bits outside the mask.
 * @example
 * ```ts
 * Ip.fromMaskBytes(Uint8Array.of(10, 0, 0, 0, 255, 0, 0, 0)).map(Ip.formatNetwork); // Ok("10.0.0.0/8")
 * ```
 * @category conversion
 */
export const fromMaskBytes: (bytes: Uint8Array) => Result<Network, NetError> = /* @__PURE__ */ Result.fn(function* fromMaskBytes(bytes: Uint8Array) {
  if (!(bytes instanceof Uint8Array) || (bytes.length !== 8 && bytes.length !== 32))
    return yield* badNetwork("Expected 8 or 32 address and mask bytes");
  const size = bytes.length / 2, mask = bytes.subarray(size);
  let prefix = 0;
  while (prefix < size * 8 && mask[prefix >> 3]! & (0x80 >> (prefix & 7))) prefix++;
  if (!hostBitsZero(mask, prefix)) return yield* badNetwork("Non-contiguous netmask");
  const address = yield* fromBytes(bytes.subarray(0, size));
  return yield* network(address, prefix);
});

/**
 * Write the address followed by its netmask: 8 bytes for IPv4 and 32 for IPv6.
 * @example
 * ```ts
 * Ip.toMaskBytes(Ip.parseNetwork("10.0.0.0/8").getOrThrow()); // [10, 0, 0, 0, 255, 0, 0, 0]
 * ```
 * @category conversion
 */
export function toMaskBytes(value: Network): Uint8Array {
  const { bytes } = value.address, out = new Uint8Array(bytes.length * 2);
  out.set(bytes);
  for (let bit = 0; bit < value.prefix; bit++) out[bytes.length + (bit >> 3)]! |= 0x80 >> (bit & 7);
  return out;
}

/**
 * Whether `address` lies inside `network`. Addresses of the other IP version never match,
 * including IPv4-mapped IPv6 addresses against IPv4 networks.
 * @example
 * ```ts
 * const net = Ip.parseNetwork("10.0.0.0/8").getOrThrow();
 * Ip.contains(net, Ip.parse("10.1.2.3").getOrThrow());        // true
 * Ip.contains(net, Ip.parse("::ffff:10.1.2.3").getOrThrow()); // false: another version
 * ```
 * @category inspection
 */
export function contains(value: Network, address: Address): boolean {
  const a = value.address.bytes, b = address.bytes;
  if (a.length !== b.length) return false;
  for (let bit = 0; bit < value.prefix; bit++) {
    const mask = 0x80 >> (bit & 7);
    if ((a[bit >> 3]! & mask) !== (b[bit >> 3]! & mask)) return false;
  }
  return true;
}
