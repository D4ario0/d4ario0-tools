/**
 * Read a `Request` or `Response` as text, bytes, form data or JSON, validate JSON
 * against a schema or stream byte chunks. Clone the message before reading if you
 * need to consume the body twice.
 *
 * Failures to read become {@link ReadError}. Invalid JSON becomes a `JsonError`, and schema
 * issues become a `SchemaError`. Validator exceptions become a `ValidatorError`.
 *
 * @example
 * ```ts
 * import { HttpBody } from "@d4ario0/stdx";
 *
 * const data = await HttpBody.json(Response.json({ ready: true }));
 * if (data.ok) console.log(data.value); // { ready: true }
 * else console.error(data.error._tag);
 * ```
 *
 * @module
 */
import { Result } from "../Result.ts";
import { JsonError, ReadError } from "./HttpError.ts";
export { JsonError, ReadError };
import * as Json from "../Encoding/Json.ts";
import type { StandardSchemaV1 } from "../Schema.ts";

const failure = (cause: unknown) => new ReadError({ cause, message: "Could not read HTTP body" });

/**
 * Consume multipart or URL-encoded form fields, preserving repeated names.
 *
 * @returns The parsed form or a {@link ReadError} if the body is unreadable or not valid form data.
 * @category reading
 */
export const formData = (v: Request | Response) =>
  Result.try(() => v.formData(), failure);

/**
 * Consume the body as UTF-8 text, using the native Fetch decoding.
 *
 * @param v - The request or response whose body to read.
 * @returns `Ok` with the text, or `Err` with a {@link ReadError}.
 * @example
 * ```ts
 * const res = new Response("<p>Hi</p>");
 * const html = await HttpBody.text(res).then(r => r.getOrDefault(""));
 * ```
 * @category reading
 */
export const text = (v: Request | Response) =>
  Result.try(() => v.text(), failure);

/**
 * Consume the body as raw bytes.
 *
 * @param v - The request or response whose body to read.
 * @returns `Ok` with a `Uint8Array`, or `Err` with a {@link ReadError}.
 * @example
 * ```ts
 * const res = new Response("Hi");
 * const bytes = await HttpBody.bytes(res); // Result<Uint8Array, ReadError>
 * ```
 * @category reading
 */
export const bytes = (v: Request | Response) =>
  Result.try(async () => new Uint8Array(await v.arrayBuffer()), failure);

/**
 * Consume the body and parse it as JSON, without assuming a shape. Use {@link decode} to validate.
 *
 * @param v - The request or response whose body to read.
 * @returns `Ok` with the parsed value typed `unknown`, or `Err` with a {@link ReadError} or `JsonError`.
 * @example
 * ```ts
 * const res = Response.json({ id: 42 });
 * const value = await HttpBody.json(res); // Result<unknown, ReadError | JsonError>
 * ```
 * @category reading
 */
export const json = (v: Request | Response) =>
  text(v).flatMap(Json.parse);

/**
 * Consume the body, parse it as JSON, and validate it with a Standard Schema (Zod, Valibot,
 * and others). Asynchronous schemas are supported.
 *
 * @param schema - The Standard Schema that describes the expected value.
 * @param v - The request or response whose body to read.
 * @returns The validated value, `ReadError` for an unreadable body, `JsonError` for invalid JSON,
 *   `SchemaError` for reported issues or `ValidatorError` if validation throws or rejects.
 * @example
 * ```ts
 * import { z } from "zod";
 *
 * const schema = z.object({ id: z.number() });
 * const user = await HttpBody.decode(schema, Response.json({ id: 42 }));
 * if (user.ok) console.log(user.value.id); // 42
 * ```
 * @category reading
 */
export const decode = <S extends StandardSchemaV1>(
  schema: S,
  v: Request | Response,
) => text(v).flatMap(body => Json.decodeAsync(schema, body));

/**
 * Read the body on demand as a stream of byte chunks. Stopping early (`break`, `return`) cancels
 * the underlying reader, so unread data is not downloaded further. A body that is absent
 * (`null`) yields no chunks.
 *
 * A read error is yielded as an `Err` and ends the stream.
 *
 * @param v - The request or response whose body to stream.
 * @returns An async generator of `Result<Uint8Array, ReadError>` chunks.
 * @example
 * ```ts
 * const res = new Response("Hi");
 * for await (const chunk of HttpBody.stream(res)) {
 *   if (!chunk.ok) break;
 *   console.log(chunk.value.byteLength);
 * }
 * ```
 * @category reading
 */
export async function* stream(v: Request | Response): AsyncGenerator<Result<Uint8Array, ReadError>> {
  if (!v.body) return;
  const opened = Result.try(() => v.body!.getReader(), failure);
  if (!opened.ok) {
    yield Result.error(opened.error);
    return;
  }
  const reader = opened.value;
  let finished = false;
  try {
    while (true) {
      const chunk = await Result.try(() => reader.read(), failure);
      if (!chunk.ok) {
        finished = true;
        yield Result.error(chunk.error);
        return;
      }
      if (chunk.value.done) {
        finished = true;
        return;
      }
      yield Result.ok(chunk.value.value);
    }
  } finally {
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
