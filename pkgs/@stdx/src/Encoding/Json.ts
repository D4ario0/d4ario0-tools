/**
 * Parse, validate and serialize JSON with typed failures. {@link parse} returns an unknown
 * value. Choose {@link decode} for synchronous Standard Schema validation or
 * {@link decodeAsync} for validators that may return a promise. Invalid JSON and
 * serialization failures produce `JsonError`; validation failures retain their schema errors.
 *
 * @example
 * ```ts
 * import { Json } from "@d4ario0/stdx";
 * import * as z from "zod";
 *
 * const Config = z.object({ port: z.number().int() });
 *
 * Json.parse("{ nope");                         // Err(JsonError)
 * Json.decode(Config, '{"port":8080}');         // Ok({ port: 8080 })
 * Json.decode(Config, '{"port":"x"}');          // Err(SchemaError): valid JSON, wrong shape
 * Json.stringify({ port: 8080 });               // Ok('{"port":8080}')
 * ```
 *
 * @module
 */

import { AsyncResult, Result } from "../Result.ts";
import { TaggedError } from "../Data/TaggedErrors.ts";
import * as Schema from "../Schema.ts";
import type { StandardSchemaV1 } from "../Schema.ts";

/**
 * Parsing or serializing JSON failed.
 *
 * @category errors
 */
export class JsonError extends /* @__PURE__ */ TaggedError("Json.JsonError")<{
  cause: unknown;
  message: string;
}> {}

/**
 * Parse a JSON document.
 *
 * @param v - JSON text.
 * @returns `Ok` with the parsed value (`unknown`: validate it, for example with `Schema.parse`),
 *   or `Err` with a {@link JsonError}.
 * @example
 * ```ts
 * Json.parse("[1,2]").getOrThrow(); // [1, 2]
 * Json.parse("nope"); // Err(JsonError)
 * ```
 * @category decoding
 */
export const parse = (v: string): Result<unknown, JsonError> =>
  Result.try(() => JSON.parse(v) as unknown, (cause) => new JsonError({ cause, message: "Invalid JSON" }));

/**
 * Parse JSON and validate it with any Standard Schema, in one step.
 *
 * @param schema - Any Standard Schema (Zod, Valibot, ArkType...).
 * @param v - JSON text.
 * @returns `Ok` with the schema's output, or `Err` with a {@link JsonError} (not valid JSON) or a
 *   `SchemaError` (value rejected). A schema that validates asynchronously is an
 *   `AsyncSchemaError`; use {@link decodeAsync} for it. A thrown validator exception becomes `ValidatorError`.
 * @example
 * ```ts
 * import * as z from "zod";
 * Json.decode(z.object({ port: z.number() }), '{"port":8080}').getOrThrow(); // { port: 8080 }
 * ```
 * @category decoding
 */
export const decode = <S extends StandardSchemaV1>(
  schema: S,
  v: string,
): Result<StandardSchemaV1.InferOutput<S>, JsonError | Schema.SchemaError | Schema.AsyncSchemaError | Schema.ValidatorError> => {
  const parsed = parse(v);
  return parsed.ok ? Schema.parse(schema, parsed.value) : parsed;
};

/**
 * Parse JSON and await validation with a synchronous or asynchronous schema.
 *
 * @param schema - Any Standard Schema, sync or async.
 * @param v - JSON text.
 * @returns `JsonError` for malformed JSON, `SchemaError` for reported issues or
 * `ValidatorError` if validation throws or rejects.
 * @example
 * ```ts
 * import { Json } from "@d4ario0/stdx";
 * import * as z from "zod";
 * const result = await Json.decodeAsync(z.number(), "42");
 * if (result.ok) console.log(result.value); // 42
 * ```
 * @category decoding
 */
export const decodeAsync = <S extends StandardSchemaV1>(
  schema: S,
  v: string,
): AsyncResult<StandardSchemaV1.InferOutput<S>, JsonError | Schema.SchemaError | Schema.ValidatorError> => {
  const parsed = parse(v);
  return parsed.ok ? Schema.parseAsync(schema, parsed.value) : AsyncResult.error(parsed.error);
};

/**
 * Serialize a value to JSON.
 *
 * @param v - The value. Standard `JSON.stringify` rules apply, including `toJSON`.
 * @returns `Ok` with the JSON text, or `Err` with a {@link JsonError} for cycles, `BigInt`, and
 *   values with no JSON form (`undefined`, functions, symbols), which `JSON.stringify` would
 *   otherwise turn into `undefined`.
 * @example
 * ```ts
 * Json.stringify({ a: [1, 2] }).getOrThrow(); // '{"a":[1,2]}'
 * Json.stringify(undefined); // Err(JsonError)
 * ```
 * @category encoding
 */
export const stringify = (v: unknown): Result<string, JsonError> =>
  Result.try(() => {
    const s = JSON.stringify(v) as string | undefined;
    if (s === undefined) throw new TypeError("Value is not JSON-serializable");
    return s;
  }, (cause) => new JsonError({ cause, message: "Cannot serialize to JSON" }));
