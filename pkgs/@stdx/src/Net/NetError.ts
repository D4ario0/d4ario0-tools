/**
 * The one error of the `Net` modules (`Ip`, `IpInterface`, `Host`). Every failure carries a `kind`, so a
 * caller can branch on it without parsing the message:
 *
 * - `InvalidAddress`: text or bytes are not an IPv4 or IPv6 address.
 * - `InvalidNetwork`: a CIDR range or mask is malformed, out of range, non-contiguous, or has host bits set.
 * - `InvalidHost`: text is neither an IP address nor a valid domain name.
 * - `InvalidPort`: a port is not an integer from 0 to 65535.
 *
 * The `_tag` is `"Net.NetError"`.
 *
 * @example
 * ```ts
 * import { Host, Ip } from "@d4ario0/stdx";
 *
 * const address = Ip.parse("300.1.1.1");
 * if (!address.ok) address.error.kind; // "InvalidAddress"
 *
 * const endpoint = Host.parseHostPort("example.com:99999");
 * if (!endpoint.ok) endpoint.error.kind; // "InvalidPort"
 * ```
 *
 * @module
 */
import { TaggedError } from "../Data/TaggedErrors.ts";

/**
 * Input was not a valid address or network.
 *
 * - `InvalidAddress`: text or bytes are not an IPv4 or IPv6 address.
 * - `InvalidNetwork`: a CIDR range or mask is malformed, out of range, non-contiguous, or has host bits set.
 * - `InvalidHost`: text is neither an IP address nor a valid domain name.
 * - `InvalidPort`: a port is not an integer from 0 to 65535.
 *
 * @category errors
 */
export class NetError extends /* @__PURE__ */ TaggedError("Net.NetError")<{
  kind: "InvalidAddress" | "InvalidNetwork" | "InvalidHost" | "InvalidPort";
  message: string;
}> {}
