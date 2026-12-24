/** HMAC over any `Hasher`, with constant-time verification. @internal */
import { hmac as nobleHmac } from "../../../../_internal/noble/hashes/hmac.ts";
import * as Bytes from "@d4ario0/stdx/bytes";
import { bytes, type Hasher, type Input } from "./hash.ts";

/**
 * Authenticate `data` with `key`. Keys longer than the hash block are hashed first, as RFC 2104 specifies.
 * @category authentication
 */
export function hmac(hash: Hasher, key: Input, data: Input): Uint8Array<ArrayBuffer> {
  return nobleHmac(hash.raw, bytes(key), bytes(data)) as Uint8Array<ArrayBuffer>;
}

/**
 * Recompute the tag and compare it in constant time.
 * @category authentication
 */
export function verify(hash: Hasher, key: Input, data: Input, tag: Uint8Array): boolean {
  return Bytes.equalsConstantTime(hmac(hash, key, data), tag);
}
