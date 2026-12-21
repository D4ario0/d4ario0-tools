/**
 * Synchronous digests on `node:crypto`, with a wider set than Web Crypto: SHA-1, SHA-256, SHA-384, SHA-512,
 * SHA3-256, SHA3-512, MD5 and RIPEMD-160. SHA-1, MD5 and RIPEMD-160 are legacy: use them only for formats that
 * require them. Text is hashed as UTF-8 and the result is a plain `Uint8Array`. An unknown algorithm is an
 * `InvalidArgument` error. For portable code that also runs in browsers and Workers, use `Crypto.Hash`.
 *
 * @example
 * ```ts
 * import { Hex } from "@d4ario0/stdx";
 * import { NodeCrypto } from "@d4ario0/stdx/Runtime/Node";
 *
 * const hex = NodeCrypto.Hash.digest("SHA-256", "abc").map(Hex.encode);
 * ```
 *
 * @module
 */
import { createHash } from "node:crypto";
import { plain, node, type Input } from "./internal.ts";

const names = {
  "SHA-1": "sha1", "SHA-256": "sha256", "SHA-384": "sha384", "SHA-512": "sha512",
  "SHA3-256": "sha3-256", "SHA3-512": "sha3-512", MD5: "md5", RIPEMD160: "ripemd160",
} as const;

/**
 * Supported digests. `SHA-1`, `MD5` and `RIPEMD160` are legacy.
 * @category types
 */
export type Algorithm = keyof typeof names;

/**
 * Node's name for an algorithm, shared with the other modules.
 * @internal
 */
export const nameOf = (algorithm: Algorithm): string => names[algorithm];

/**
 * Hash a message. Text is UTF-8.
 * @category hashing
 */
export const digest = (algorithm: Algorithm, data: Input) =>
  node("digest", () => plain(createHash(names[algorithm]).update(data).digest()), "InvalidArgument");
