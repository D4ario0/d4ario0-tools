/**
 * Synchronous key derivation on `node:crypto`: `hkdf` expands key material that is already random,
 * `pbkdf2` and `scrypt` stretch a low-entropy password. Choose scrypt for new password-based keys where you
 * control both sides (it defaults to `N = 2^15`, `r = 8`, `p = 1`), and PBKDF2 when a format or protocol
 * requires it. A password may be wrapped in `Redacted`. Lengths are in bytes, and invalid parameters are an
 * `InvalidArgument` error. These derive keys; to store a password for later checking, use `Crypto.Password`.
 *
 * @example
 * ```ts
 * import { NodeCrypto } from "@d4ario0/stdx/Runtime/Node";
 *
 * const { Kdf } = NodeCrypto;
 * const key = Kdf.scrypt("correct horse", { salt: "per-user salt", length: 32 }).getOrThrow();
 * const next = Kdf.hkdf("SHA-256", key, { info: "app/session", length: 32 }).getOrThrow();
 * ```
 *
 * @module
 */
import { hkdfSync, pbkdf2Sync, scryptSync } from "node:crypto";
import type { Redacted } from "../../../Logging/Redacted.ts";
import { unredact } from "../../../_internal/crypto.ts";
import { nameOf, type Algorithm } from "./Hash.ts";
import { node, plain, type Input } from "./internal.ts";

/**
 * Derive `length` bytes from key material using HKDF (RFC 5869).
 * @category derivation
 */
export const hkdf = (
  algorithm: Algorithm, key: Input,
  options: { length: number; salt?: Input; info?: Input },
) => node("hkdf", () =>
  plain(new Uint8Array(hkdfSync(nameOf(algorithm), key, options.salt ?? "", options.info ?? "", options.length))),
  "InvalidArgument");

/**
 * Derive `length` bytes from a password and salt using PBKDF2 (RFC 8018).
 * @category derivation
 */
export const pbkdf2 = (
  algorithm: Algorithm, password: Input | Redacted<Input>,
  options: { salt: Input; iterations: number; length: number },
) => node("pbkdf2", () =>
  plain(pbkdf2Sync(unredact(password), options.salt, options.iterations, options.length, nameOf(algorithm))),
  "InvalidArgument");

/**
 * Derive `length` bytes with scrypt (RFC 7914). Defaults to `N = 2^15`, `r = 8`, `p = 1`.
 * @category derivation
 */
export const scrypt = (
  password: Input | Redacted<Input>,
  options: { salt: Input; length: number; N?: number; r?: number; p?: number },
) => node("scrypt", () =>
  plain(scryptSync(unredact(password), options.salt, options.length, {
    N: options.N ?? 2 ** 15, r: options.r ?? 8, p: options.p ?? 1, maxmem: 256 * (options.N ?? 2 ** 15) * (options.r ?? 8),
  })),
  "InvalidArgument");
