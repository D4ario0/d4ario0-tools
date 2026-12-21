/**
 * The DNS port: record types, the {@link Dns} interface that adapters implement, and
 * {@link DnsError}. `@d4ario0/stdx` ships no resolver: a runtime adapter (for example one built on
 * `node:dns`) implements it, and tests can pass a plain object.
 *
 * Every operation returns at least one result or fails with a `DnsError`. Adapters receive
 * validated {@link Host.DomainName} values, so they never parse names.
 *
 * @example
 * ```ts
 * import { Dns, Host } from "@d4ario0/stdx";
 *
 * async function mailHosts(dns: Dns.Dns, domain: string) {
 *   const name = Host.parseDomain(domain);
 *   if (!name.ok) return name;
 *   return (await dns.resolve(name.value, "MX")).map(records => records.map(r => r.exchange));
 * }
 * ```
 * @module
 */
import { TaggedError } from "../Data/TaggedErrors.ts";
import type { AsyncResult } from "../Result.ts";
import type * as Host from "./Host.ts";
import * as Ip from "./Ip.ts";

/** A DNS record. `type` is the discriminant. */
export type DnsRecord =
  | { readonly type: "A"; readonly address: Ip.Address }
  | { readonly type: "AAAA"; readonly address: Ip.Address }
  | { readonly type: "CAA"; readonly critical: boolean; readonly tag: string; readonly value: string }
  | { readonly type: "CNAME"; readonly name: Host.DomainName }
  | { readonly type: "MX"; readonly priority: number; readonly exchange: Host.DomainName }
  | { readonly type: "NS"; readonly name: Host.DomainName }
  | { readonly type: "PTR"; readonly name: Host.DomainName }
  | {
    readonly type: "SOA";
    readonly primary: Host.DomainName;
    readonly admin: string;
    readonly serial: number;
    readonly refresh: number;
    readonly retry: number;
    readonly expire: number;
    readonly minimumTtl: number;
  }
  | {
    readonly type: "SRV";
    readonly priority: number;
    readonly weight: number;
    readonly port: number;
    readonly target: Host.DomainName;
  }
  /** One TXT record: its character strings in order. Join them for SPF or DKIM values. */
  | { readonly type: "TXT"; readonly chunks: readonly string[] };

/** The `type` values of {@link DnsRecord}. */
export type RecordType = DnsRecord["type"];

/** The record variant for a type name. */
export type RecordFor<T extends RecordType> = Extract<DnsRecord, { readonly type: T }>;

/**
 * Every supported {@link RecordType}.
 * @category inspection
 */
export const recordTypes: readonly RecordType[] = ["A", "AAAA", "CAA", "CNAME", "MX", "NS", "PTR", "SOA", "SRV", "TXT"];

/**
 * Why a DNS operation failed.
 *
 * - `NotFound`: the name or record type does not exist, or the answer was empty.
 * - `Timeout`, `Temporary`, `ServerFailure`: transient, see {@link isTemporary}.
 * - `Refused`: the server refused the query.
 * - `BadName`: the platform rejected the name.
 * - `InvalidResponse`: the answer could not be converted to records.
 * - `Unsupported`: the platform cannot run this operation or record type.
 * - `Unknown`: anything else; inspect `cause`.
 */
export type DnsErrorReason =
  | "NotFound" | "Timeout" | "Temporary" | "Refused" | "ServerFailure"
  | "BadName" | "InvalidResponse" | "Unsupported" | "Unknown";

/**
 * A failed lookup, record query or reverse lookup.
 * @category errors
 */
export class DnsError extends /* @__PURE__ */ TaggedError("Net.DnsError")<{
  reason: DnsErrorReason;
  method: "lookup" | "resolve" | "reverse";
  hostname: string;
  recordType?: RecordType;
  message: string;
  cause?: unknown;
}> {}

/**
 * Build a {@link DnsError} with a standard message.
 * @category errors
 */
export function dnsError(
  reason: DnsErrorReason,
  method: DnsError["method"],
  hostname: string,
  options?: { recordType?: RecordType; cause?: unknown },
): DnsError {
  const { recordType, cause } = options ?? {};
  return new DnsError({
    reason, method, hostname, recordType, cause,
    message: `${reason}: Dns.${method} (${hostname}${recordType ? " " + recordType : ""})`,
  });
}

/**
 * Whether retrying the same operation may succeed: `Timeout`, `Temporary` or `ServerFailure`.
 * @category errors
 */
export function isTemporary(error: DnsError): boolean {
  return error.reason === "Timeout" || error.reason === "Temporary" || error.reason === "ServerFailure";
}

/**
 * Name resolution as a port. Implementations return results in the platform's preferred order
 * and never return an empty array: they fail with `NotFound` instead.
 */
export interface Dns {
  /** Addresses to connect to for a host name, restricted to one IP version when `family` is set. */
  lookup(host: Host.DomainName, options?: { readonly family?: 4 | 6 }): AsyncResult<Ip.Address[], DnsError>;
  /** Records of one type for a name. */
  resolve<T extends RecordType>(name: Host.DomainName, type: T): AsyncResult<RecordFor<T>[], DnsError>;
  /** Host names for an address (PTR). */
  reverse(address: Ip.Address): AsyncResult<Host.DomainName[], DnsError>;
}

/**
 * The PTR query name of an address: `4.3.2.1.in-addr.arpa.` for IPv4, nibbles under
 * `ip6.arpa.` for IPv6.
 *
 * @example
 * ```ts
 * Dns.reverseName(Ip.parse("192.0.2.1").getOrThrow()); // "1.2.0.192.in-addr.arpa."
 * ```
 * @category conversion
 */
export function reverseName(address: Ip.Address): Host.DomainName {
  const name = address.version === 4
    ? [...address.bytes].reverse().join(".") + ".in-addr.arpa."
    : [...address.bytes].flatMap(b => [b >> 4, b & 15]).reverse().map(n => n.toString(16)).join(".") + ".ip6.arpa.";
  return name as Host.DomainName;
}

