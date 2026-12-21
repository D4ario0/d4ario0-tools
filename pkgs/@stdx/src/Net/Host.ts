/**
 * Parse and format host names and `host:port` endpoints as plain data.
 * A {@link Host} is an IP address or a normalized {@link DomainName}; a {@link HostPort} adds a port.
 *
 * Domain names are lowercased and checked against RFC 1123 label rules, with underscores allowed
 * for service labels such as `_dmarc`. A single trailing dot (fully qualified) is kept. Names whose
 * last label is all digits are rejected, because they read as malformed IPv4.
 *
 * @example
 * ```ts
 * import { Host } from "@d4ario0/stdx";
 *
 * Host.parseHostPort("[2001:db8::1]:443").map(Host.formatHostPort); // Ok("[2001:db8::1]:443")
 * Host.parseHostPort("Example.COM:8080").map(Host.formatHostPort);  // Ok("example.com:8080")
 * ```
 * @module
 */
import { Result } from "../Result.ts";
import * as Ip from "./Ip.ts";
import { NetError } from "./NetError.ts";

declare const domainBrand: unique symbol;

/** A lowercase domain name that passed {@link parseDomain}. Compare with `===`. */
export type DomainName = string & { readonly [domainBrand]: true };

/** An IP address or a domain name. */
export type Host =
  | { readonly kind: "ip"; readonly address: Ip.Address }
  | { readonly kind: "domain"; readonly name: DomainName };

/** A host and a port from 0 to 65535. */
export interface HostPort {
  readonly host: Host;
  readonly port: number;
}

const badHost = (message: string) => Result.error(new NetError({ kind: "InvalidHost", message }));
const badPort = (message: string) => Result.error(new NetError({ kind: "InvalidPort", message }));

/**
 * Validate and normalize a domain name.
 *
 * @returns The lowercased name, or `InvalidHost` for an empty label, a label over 63 characters,
 *   a name over 253 characters (without the trailing dot), characters outside `a-z 0-9 - _`,
 *   a label that starts or ends with `-`, or an all-numeric last label. Non-ASCII names are
 *   rejected: convert to punycode first.
 * @example
 * ```ts
 * Host.parseDomain("Mail.Example.COM."); // Ok("mail.example.com.")
 * Host.parseDomain("a..b");              // Error InvalidHost
 * ```
 * @category parsing
 */
export const parseDomain = /* @__PURE__ */ Result.fn(function* parseDomain(text: string) {
  if (typeof text !== "string") return yield* badHost("Expected a string");
  const name = text.toLowerCase();
  const relative = name.endsWith(".") ? name.slice(0, -1) : name;
  if (relative.length === 0 || relative.length > 253) return yield* badHost("Domain name must be 1 to 253 characters");
  const labels = relative.split(".");
  for (const label of labels) {
    if (!/^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label)) return yield* badHost(`Invalid label "${label}"`);
  }
  if (/^\d+$/.test(labels.at(-1)!)) return yield* badHost("Last label must not be all digits");
  return name as DomainName;
});

/**
 * Append the root dot if missing.
 * @category conversion
 */
export function toFullyQualified(name: DomainName): DomainName {
  return (name.endsWith(".") ? name : name + ".") as DomainName;
}

/**
 * Remove a trailing root dot.
 * @category conversion
 */
export function toRelative(name: DomainName): DomainName {
  return (name.endsWith(".") ? name.slice(0, -1) : name) as DomainName;
}

/**
 * Parse a host: an IP address, a bracketed IPv6 address (`[::1]`) or a domain name.
 * Anything that is not an IP address must pass {@link parseDomain}.
 *
 * @returns The host, or `InvalidHost`.
 * @example
 * ```ts
 * Host.parseHost("10.0.0.1");   // Ok({ kind: "ip", ... })
 * Host.parseHost("[::1]");      // Ok({ kind: "ip", ... })
 * Host.parseHost("example.com"); // Ok({ kind: "domain", name: "example.com" })
 * ```
 * @category parsing
 */
export const parseHost: (text: string) => Result<Host, NetError> = /* @__PURE__ */ Result.fn(function* parseHost(text: string) {
  if (typeof text !== "string") return yield* badHost("Expected a string");
  if (text.startsWith("[")) {
    if (!text.endsWith("]")) return yield* badHost("Unclosed IPv6 bracket");
    const address = Ip.parse(text.slice(1, -1));
    if (!address.ok || address.value.version !== 6) return yield* badHost("Brackets require an IPv6 address");
    return { kind: "ip", address: address.value } satisfies Host;
  }
  const address = Ip.parse(text);
  if (address.ok) return { kind: "ip", address: address.value } satisfies Host;
  const name = yield* parseDomain(text);
  return { kind: "domain", name } satisfies Host;
});

/**
 * Write a host. IPv6 addresses are not bracketed; {@link formatHostPort} adds brackets.
 * @category conversion
 */
export function formatHost(host: Host): string {
  return host.kind === "ip" ? Ip.format(host.address) : host.name;
}

/**
 * Parse a port from decimal text without leading zeros.
 * @returns The port, or `InvalidPort` outside 0 to 65535.
 * @category parsing
 */
export const parsePort = /* @__PURE__ */ Result.fn(function* parsePort(text: string) {
  if (typeof text !== "string" || !/^(0|[1-9]\d{0,4})$/.test(text) || Number(text) > 65535)
    return yield* badPort("Port must be an integer from 0 to 65535");
  return Number(text);
});

/**
 * Pair a host with a port.
 * @returns The endpoint, or `InvalidPort` if `port` is not an integer from 0 to 65535.
 * @category construction
 */
export const hostPort: (host: Host, port: number) => Result<HostPort, NetError> = /* @__PURE__ */ Result.fn(function* hostPort(host: Host, port: number) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) return yield* badPort("Port must be an integer from 0 to 65535");
  return { host, port };
});

/**
 * Parse `host:port`. IPv6 hosts need brackets: `[::1]:80`. The port is required.
 *
 * @returns The endpoint, `InvalidHost` for a bad host or missing port separator, or `InvalidPort`.
 * @example
 * ```ts
 * Host.parseHostPort("example.com:80"); // Ok
 * Host.parseHostPort("::1:80");         // Error InvalidHost: bracket IPv6 hosts
 * Host.parseHostPort("example.com");    // Error InvalidHost: missing port
 * ```
 * @category parsing
 */
export const parseHostPort: (text: string) => Result<HostPort, NetError> = /* @__PURE__ */ Result.fn(function* parseHostPort(text: string) {
  if (typeof text !== "string") return yield* badHost("Expected a string");
  const close = text.startsWith("[") ? text.indexOf("]") : -1;
  const colon = close >= 0 ? close + 1 : text.lastIndexOf(":");
  if (colon < 0 || text[colon] !== ":" || (close < 0 && text.indexOf(":") !== colon))
    return yield* badHost("Expected host:port, with IPv6 hosts in brackets");
  const host = yield* parseHost(text.slice(0, colon));
  const port = yield* parsePort(text.slice(colon + 1));
  return { host, port };
});

/**
 * Write `host:port`, bracketing IPv6 addresses.
 * @category conversion
 */
export function formatHostPort(value: HostPort): string {
  const host = formatHost(value.host);
  return (value.host.kind === "ip" && value.host.address.version === 6 ? `[${host}]` : host) + ":" + value.port;
}
