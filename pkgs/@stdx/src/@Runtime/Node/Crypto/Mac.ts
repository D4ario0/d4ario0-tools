/**
 * HMAC on `node:crypto`, synchronous. `hmac(algorithm, key, data)` returns the tag, and `verify` recomputes it and
 * compares with `timingSafeEqual`, so use it instead of comparing tags yourself. A tag of the wrong length is
 * `Ok(false)`, and an empty key is an `InvalidKey` error. Algorithms are the ones from `Hash`; SHA-1 is for
 * legacy interoperability only.
 *
 * @example
 * ```ts
 * import { NodeCrypto } from "@d4ario0/stdx/Runtime/Node";
 *
 * const { Mac } = NodeCrypto;
 * const tag = Mac.hmac("SHA-256", "shared secret", "message").getOrThrow();
 * Mac.verify("SHA-256", "shared secret", "message", tag).getOrThrow(); // true
 * ```
 *
 * @module
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { nameOf, type Algorithm } from "./Hash.ts";
import { fail, node, plain, type Input } from "./internal.ts";

/**
 * Authenticate `data` with `key`. `SHA-1` is legacy interoperability only.
 * @category authentication
 */
export const hmac = (algorithm: Algorithm, key: Input, data: Input) =>
  key.length
    ? node("hmac", () => plain(createHmac(nameOf(algorithm), key).update(data).digest()), "InvalidArgument")
    : fail("hmac", "InvalidKey", "Empty HMAC key");

/**
 * Recompute the tag and compare it in constant time. A tag of the wrong length is `Ok(false)`.
 * @category authentication
 */
export const verify = (algorithm: Algorithm, key: Input, data: Input, tag: Uint8Array) =>
  hmac(algorithm, key, data).map(expected => expected.byteLength === tag.byteLength && timingSafeEqual(expected, tag));
