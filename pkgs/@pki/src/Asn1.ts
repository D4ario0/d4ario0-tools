/**
 * Describe ASN.1 values to encode with `Der.encode`. Values are plain readonly data, so building
 * one never fails: `Der.encode` checks the whole tree at once and reports the first problem with
 * its path. Use {@link raw} to embed an element you parsed or encoded earlier.
 *
 * @example
 * ```ts
 * import { Asn1, Der } from "@d4ario0/pki";
 *
 * // AlgorithmIdentifier for sha256WithRSAEncryption.
 * const algorithm = Asn1.sequence(Asn1.oid("1.2.840.113549.1.1.11"), Asn1.null());
 * Der.encode(algorithm); // Ok(30 0d 06 09 2a 86 48 86 f7 0d 01 01 0b 05 00)
 * ```
 * @module
 */

/** Character sets of the ASN.1 string types used in certificates. */
export type StringKind = "utf8" | "printable" | "ia5" | "numeric" | "bmp";

/** One ASN.1 value. Build values with the functions in this module, not by hand. */
export type Value =
  | { readonly type: "boolean"; readonly value: boolean }
  | { readonly type: "integer"; readonly value: bigint | number | Uint8Array }
  | { readonly type: "enumerated"; readonly value: bigint | number }
  | { readonly type: "bitString"; readonly bytes: Uint8Array; readonly unusedBits: number }
  | { readonly type: "octetString"; readonly bytes: Uint8Array }
  | { readonly type: "null" }
  | { readonly type: "oid"; readonly value: string }
  | { readonly type: "string"; readonly kind: StringKind; readonly value: string }
  | { readonly type: "time"; readonly kind: "utc" | "generalized"; readonly value: Date | number }
  | { readonly type: "sequence"; readonly items: readonly Value[] }
  | { readonly type: "set"; readonly items: readonly Value[] }
  | { readonly type: "explicit"; readonly tag: number; readonly value: Value }
  | { readonly type: "implicit"; readonly tag: number; readonly value: Value }
  | { readonly type: "raw"; readonly bytes: Uint8Array };

/**
 * Build a BOOLEAN, encoded as `ff` or `00`.
 * @example
 * ```ts
 * Der.encode(Asn1.boolean(true)); // Ok(01 01 ff)
 * ```
 * @category construction
 */
export const boolean = (value: boolean): Value => ({ type: "boolean", value });

/**
 * Build an INTEGER. A `number` must be a safe integer. A `Uint8Array` is an unsigned big-endian magnitude,
 * such as an RSA modulus: leading zeros are dropped and a sign byte is added when needed.
 * @example
 * ```ts
 * Der.encode(Asn1.integer(128)); // Ok(02 02 00 80)
 * ```
 * @category construction
 */
export const integer = (value: bigint | number | Uint8Array): Value => ({ type: "integer", value });

/**
 * Build an ENUMERATED, encoded like an INTEGER.
 * @example
 * ```ts
 * Der.encode(Asn1.enumerated(1)); // Ok(0a 01 01), such as CRLReason keyCompromise
 * ```
 * @category construction
 */
export const enumerated = (value: bigint | number): Value => ({ type: "enumerated", value });

/**
 * Build a BIT STRING. DER requires the `unusedBits` trailing bits of the last byte to be zero.
 *
 * @param unusedBits - 0 to 7, and 0 for an empty string. Keys and signatures always use 0.
 * @example
 * ```ts
 * Der.encode(Asn1.bitString(Uint8Array.of(0x80), 7)); // Ok(03 02 07 80)
 * ```
 * @category construction
 */
export const bitString = (bytes: Uint8Array, unusedBits = 0): Value => ({ type: "bitString", bytes, unusedBits });

/**
 * Build an OCTET STRING.
 * @example
 * ```ts
 * Der.encode(Asn1.octetString(Uint8Array.of(0xca, 0xfe))); // Ok(04 02 ca fe)
 * ```
 * @category construction
 */
export const octetString = (bytes: Uint8Array): Value => ({ type: "octetString", bytes });

const nullValue = (): Value => ({ type: "null" });
/**
 * Build a NULL, as in the parameters of many AlgorithmIdentifiers.
 * @example
 * ```ts
 * Der.encode(Asn1.null()); // Ok(05 00)
 * ```
 * @category construction
 */
export { nullValue as null };

/**
 * Build an OBJECT IDENTIFIER in dotted decimal, such as `"2.5.4.3"`.
 * @example
 * ```ts
 * Der.encode(Asn1.oid("2.5.4.3")); // Ok(06 03 55 04 03)
 * ```
 * @category construction
 */
export const oid = (value: string): Value => ({ type: "oid", value });

/**
 * Build a UTF8String. The text must be well formed, without lone surrogates.
 * @example
 * ```ts
 * Der.encode(Asn1.utf8String("é")); // Ok(0c 02 c3 a9)
 * ```
 * @category construction
 */
export const utf8String = (value: string): Value => ({ type: "string", kind: "utf8", value });
/**
 * Build a PrintableString: letters, digits, space and `'()+,-./:=?`.
 * @example
 * ```ts
 * Der.encode(Asn1.printableString("US")); // Ok(13 02 55 53)
 * ```
 * @category construction
 */
export const printableString = (value: string): Value => ({ type: "string", kind: "printable", value });
/**
 * Build an IA5String: ASCII, as used for email addresses, DNS names and URIs.
 * @example
 * ```ts
 * Der.encode(Asn1.ia5String("a@example.com"));
 * ```
 * @category construction
 */
export const ia5String = (value: string): Value => ({ type: "string", kind: "ia5", value });
/**
 * Build a NumericString: digits and space.
 * @example
 * ```ts
 * Der.encode(Asn1.numericString("0123"));
 * ```
 * @category construction
 */
export const numericString = (value: string): Value => ({ type: "string", kind: "numeric", value });
/**
 * Build a BMPString: UTF-16BE, limited to the Basic Multilingual Plane.
 * @example
 * ```ts
 * Der.encode(Asn1.bmpString("Key")); // Ok(1e 06 00 4b 00 65 00 79), as PKCS#12 friendly names use
 * ```
 * @category construction
 */
export const bmpString = (value: string): Value => ({ type: "string", kind: "bmp", value });

/**
 * Build a UTCTime for whole seconds in 1950 to 2049. Pass a Date or Unix seconds.
 * @example
 * ```ts
 * Der.encode(Asn1.utcTime(0)); // UTCTime 700101000000Z
 * ```
 * @category construction
 */
export const utcTime = (value: Date | number): Value => ({ type: "time", kind: "utc", value });
/**
 * Build a GeneralizedTime for whole seconds in years 0 to 9999, without fractions. Pass a Date or Unix seconds.
 * @example
 * ```ts
 * Der.encode(Asn1.generalizedTime(new Date("2050-01-01T00:00:00Z"))); // 20500101000000Z
 * ```
 * @category construction
 */
export const generalizedTime = (value: Date | number): Value => ({ type: "time", kind: "generalized", value });

/**
 * Choose a certificate or CRL time as RFC 5280 requires: UTCTime through 2049 and GeneralizedTime from 2050.
 *
 * @param value - A Date or Unix seconds.
 * @example
 * ```ts
 * Asn1.time(Date.UTC(2049, 0, 1) / 1000).type; // "time" with kind "utc"; 2050 and later use "generalized"
 * ```
 * @category construction
 */
export function time(value: Date | number): Value {
  const ms = typeof value === "number" ? value * 1000 : value.getTime();
  return new Date(ms).getUTCFullYear() < 2050 ? utcTime(value) : generalizedTime(value);
}

/**
 * Build a SEQUENCE or SEQUENCE OF, in the given order.
 * @example
 * ```ts
 * Der.encode(Asn1.sequence(Asn1.integer(1), Asn1.null())); // Ok(30 05 02 01 01 05 00)
 * ```
 * @category construction
 */
export const sequence = (...items: Value[]): Value => ({ type: "sequence", items });

/**
 * Build a SET or SET OF. `Der.encode` sorts the encoded items, as DER requires.
 * @example
 * ```ts
 * Der.encode(Asn1.set(Asn1.integer(2), Asn1.integer(1))); // Ok(31 06 02 01 01 02 01 02): sorted
 * ```
 * @category construction
 */
export const set = (...items: Value[]): Value => ({ type: "set", items });

/**
 * Wrap a value in a context-specific EXPLICIT tag, such as `[0]` for a certificate version.
 * @example
 * ```ts
 * Der.encode(Asn1.explicit(0, Asn1.integer(2))); // Ok(a0 03 02 01 02), a v3 certificate version
 * ```
 * @category construction
 */
export const explicit = (tag: number, value: Value): Value => ({ type: "explicit", tag, value });

/**
 * Replace a value's tag with a context-specific IMPLICIT tag, keeping its primitive or
 * constructed form. For example, `implicit(2, ia5String("example.com"))` is a dNSName.
 * @example
 * ```ts
 * Der.encode(Asn1.implicit(2, Asn1.ia5String("example.com"))); // Ok(82 0b ...), a dNSName
 * ```
 * @category construction
 */
export const implicit = (tag: number, value: Value): Value => ({ type: "implicit", tag, value });

/**
 * Embed one DER-encoded element, such as `element.raw` from `Der.parse`. `Der.encode`
 * checks it and copies it unchanged, so signed data such as a TBSCertificate keeps its exact bytes.
 * @example
 * ```ts
 * const encoded = Uint8Array.of(0x02, 0x01, 0x05);
 * Der.encode(Asn1.sequence(Asn1.raw(encoded))); // Ok(30 03 02 01 05)
 * ```
 * @category construction
 */
export const raw = (bytes: Uint8Array): Value => ({ type: "raw", bytes });
