/**
 * Non-cryptographic checksums for catching accidental corruption, the kind file formats embed (PNG chunks,
 * gzip, ZIP). `crc32` returns the CRC-32 of the bytes as an unsigned 32-bit number.
 *
 * A checksum does not resist tampering: anyone can change data and recompute it. Use `Crypto.Hash` to
 * fingerprint content and `Crypto.Mac` or `Crypto.Signature` to authenticate it.
 *
 * @example
 * ```ts
 * import { Checksum, Utf8 } from "@d4ario0/stdx";
 *
 * Checksum.crc32(Utf8.encode("123456789")); // 0xcbf43926
 * ```
 *
 * @module
 */

let table: Uint32Array | undefined;

const crcTable = (): Uint32Array => {
  if (table) return table;
  table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
};

/**
 * CRC-32 (ISO-HDLC, the variant in PNG, gzip and ZIP) as an unsigned 32-bit integer.
 * Pass the previous result as `crc` to continue over data split into parts.
 *
 * @example
 * ```ts
 * const whole = Checksum.crc32(Utf8.encode("123456789"));
 * const parts = Checksum.crc32(Utf8.encode("6789"), Checksum.crc32(Utf8.encode("12345")));
 * whole === parts; // true
 * ```
 * @category checksums
 */
export const crc32 = (bytes: Uint8Array, crc = 0): number => {
  const t = crcTable();
  let c = ~crc;
  for (let i = 0; i < bytes.length; i++) c = t[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
};
