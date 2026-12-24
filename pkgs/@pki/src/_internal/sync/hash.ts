/** SHA-1 and SHA-2 over noble as callable hashers, which HMAC, PBKDF2 and the RFC 7292 KDF take. @internal */
import * as Utf8 from "@d4ario0/stdx/Encoding/Utf8";
import type { CHash } from "../../../../_internal/noble/hashes/utils.ts";
import { sha256 as nobleSha256, sha384 as nobleSha384, sha512 as nobleSha512 } from "../../../../_internal/noble/hashes/sha2.ts";
import { sha1 as nobleSha1 } from "../../../../_internal/noble/hashes/legacy.ts";

/** Text is encoded as UTF-8. Bytes are used as they are. */
export type Input = string | Uint8Array;

export const bytes = (v: Input): Uint8Array => (typeof v === "string" ? Utf8.encode(v) : v);

/** A hash function. Call it for a one-shot digest. */
export interface Hasher {
  (data: Input): Uint8Array<ArrayBuffer>;
  /** Digest size in bytes. */
  readonly outputLen: number;
  /** Internal block size in bytes, which HMAC and the RFC 7292 KDF need. */
  readonly blockLen: number;
  /** The noble implementation, for HMAC and PBKDF2. */
  readonly raw: CHash;
}

const hasher = (raw: CHash): Hasher =>
  Object.assign((data: Input) => raw(bytes(data)) as Uint8Array<ArrayBuffer>, {
    outputLen: raw.outputLen, blockLen: raw.blockLen, raw,
  });

export const sha1: Hasher = /* @__PURE__ */ hasher(nobleSha1);
export const sha256: Hasher = /* @__PURE__ */ hasher(nobleSha256);
export const sha384: Hasher = /* @__PURE__ */ hasher(nobleSha384);
export const sha512: Hasher = /* @__PURE__ */ hasher(nobleSha512);
