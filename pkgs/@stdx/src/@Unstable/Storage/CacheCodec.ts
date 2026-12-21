/**
 * Convert cached values to and from what a store holds. {@link passThroughCodec} stores
 * values as-is, {@link jsonCodec} stores JSON text, and {@link schemaCodec} stores JSON
 * text and validates it on read.
 *
 * Dates go through JSON as ISO strings. Cache `Temporal.Instant` values, whose `toJSON` is
 * ISO 8601, and parse them back in the schema. `cacheAside` treats a decode failure as a
 * miss, so entries that no longer match the schema reload.
 *
 * @example
 * ```ts
 * import { DateTime, Temporal } from "@d4ario0/stdx";
 * import { schemaCodec } from "@d4ario0/stdx/Unstable";
 * import * as v from "valibot";
 *
 * const Seen = v.object({ at: v.pipe(v.string(), v.transform(iso => DateTime.parseInstant(iso).getOrThrow())) });
 * const codec = schemaCodec(Seen);
 * const decoded = codec.decode(codec.encode({ at: Temporal.Instant.from("2024-01-02T03:04:05Z") }));
 * if (decoded.ok) decoded.value.at.epochMilliseconds; // 1704164645000
 * ```
 * @module
 */
import { Json } from "../../Encoding/index.ts";
import { Result } from "../../Result.ts";
import type { StandardSchemaV1 } from "../../Schema.ts";
import { CacheDecodeError } from "./PersistenceError.ts";

/**
 * Converts a value of type `T` to a stored representation and back.
 * @category types
 */
export interface CacheCodec<T, Stored = unknown> {
  encode(value: T): Stored;
  /** Rebuild the value. Return a failure for entries this codec does not recognise. */
  decode(stored: Stored): Result<T, CacheDecodeError>;
}

/**
 * Store values unchanged. Only valid for values that are already strings, because stores hold
 * strings. Decoding performs no validation. Prefer {@link jsonCodec} or {@link schemaCodec}.
 *
 * @category construction
 */
export const passThroughCodec: CacheCodec<any, any> = {
  encode: value => value,
  decode: stored => Result.ok(stored),
};

const decodeError = (cause: unknown) => new CacheDecodeError({ message: "Cached entry could not be decoded", cause });

/**
 * Store values as JSON text for string-only stores. Decoding does not validate, so
 * `Date` and `Temporal` values come back as ISO strings. Use {@link schemaCodec} to revive them.
 *
 * @category construction
 */
export const jsonCodec: CacheCodec<any, string> = {
  encode: value => JSON.stringify(value),
  decode: stored => Json.parse(stored).mapError(decodeError),
};

/**
 * Store the schema's input as JSON text and validate it on read. The encoded value must
 * serialize to something the schema accepts: a `Temporal.Instant` becomes its ISO string,
 * which the schema parses back. Async schemas fail to decode.
 *
 * @category construction
 */
export function schemaCodec<S extends StandardSchemaV1>(
  schema: S,
): CacheCodec<StandardSchemaV1.InferOutput<S>, string> {
  return {
    encode: value => JSON.stringify(value),
    decode: stored => Json.decode(schema, stored).mapError(decodeError),
  };
}
