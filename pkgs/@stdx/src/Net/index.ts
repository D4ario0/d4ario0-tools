/**
 * Parse and compare IP addresses, networks and host names, and resolve them through a DNS port.
 * @module
 */
/** Parse, format and classify IPv4 and IPv6 addresses and networks. */
export * as Ip from "./Ip.ts";
/** An address together with its network prefix. */
export * as IpInterface from "./IpInterface.ts";
/** Parse and validate domain names, IP literals and host:port pairs. */
export * as Host from "./Host.ts";
/** The DNS port that runtime adapters implement. */
export * as Dns from "./Dns.ts";
/** Resolve hosts to addresses through a Dns adapter. */
export * as AddressResolver from "./AddressResolver.ts";
export { NetError } from "./NetError.ts";
