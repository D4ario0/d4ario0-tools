/**
 * Validate unknown input with any Standard Schema v1 validator (Zod, Valibot, ArkType and others) and
 * get a `Result` instead of a thrown error or a library-specific report. `parse` runs a synchronous
 * validator and returns the validated value; reported issues become a `SchemaError` that keeps them.
 * `parseAsync` also accepts validators that return a promise.
 *
 * A validator that throws or rejects is not an input problem, it is a bug in the schema: `parseAsync` returns it
 * as a `ValidatorError`, and `parse` returns an `AsyncSchemaError` when a schema turns out to be asynchronous.
 * `Json.decode` and `Xml.decode` parse text and validate it in one step with the same errors.
 *
 * @example
 * ```ts
 * import { Schema } from "@d4ario0/stdx";
 * import * as z from "zod";
 * const result = Schema.parse(z.string(), 42);
 * if (!result.ok) console.log(result.error); // SchemaError
 * ```
 *
 * @module
 */
import { Result, type AsyncResult } from "./Result.ts";
import { TaggedError } from "./Data/TaggedErrors.ts";
import type { StandardSchemaV1 } from "./_internal/shims/standard-schema/StandardSchema.ts";

/**
 * The structural validation contract implemented by Standard Schema v1 libraries.
 *
 * @category types
 */
export type { StandardSchemaV1 };

/**
 * The input type declared by a schema before validation and transformations.
 *
 * @category types
 */
export type InferInput<S extends StandardSchemaV1> = StandardSchemaV1.InferInput<S>;

/**
 * The value produced by successful validation, including any transformations.
 *
 * @category types
 */
export type InferOutput<S extends StandardSchemaV1> = StandardSchemaV1.InferOutput<S>;

/**
 * Validation failed. The message summarizes all issues with dot-separated paths.
 *
 * @category errors
 */
export class SchemaError extends /* @__PURE__ */ TaggedError("SchemaError")<{
  /** The original issues, in the order reported by the validator. */
  issues: ReadonlyArray<StandardSchemaV1.Issue>;
  message: string;
}> {}

/**
 * The validator returned a promise to {@link parse}. Use {@link parseAsync} instead.
 *
 * @category errors
 */
export class AsyncSchemaError extends /* @__PURE__ */ TaggedError("AsyncSchemaError")<{ message: string }> {}

function formatIssue({ path, message }: StandardSchemaV1.Issue): string {
  if (!path?.length) return message;
  const keys = path.map(segment => String(typeof segment === "object" ? segment.key : segment));
  return `${keys.join(".")}: ${message}`;
}

// Standard Schema reports validation issues without a vendor runtime import.
// Keep the original issues, including any vendor-specific fields.
function validate(
  schema: StandardSchemaV1,
  input: unknown,
  options?: StandardSchemaV1.Options,
) {
  const result = schema["~standard"].validate(input, options);
  return "then" in result ? Promise.resolve(result).then(toResult) : toResult(result);
}

function toResult(result: StandardSchemaV1.Result<unknown>): Result<unknown, SchemaError> {
  if (!result.issues) return Result.ok(result.value);
  const { issues } = result;
  return Result.error(new SchemaError({ issues, message: issues.map(formatIssue).join("; ") }));
}

/**
 * The validator threw or rejected instead of reporting validation issues. `cause` holds the
 * thrown value or rejection reason, which may not be an Error.
 *
 * @category errors
 */
export class ValidatorError extends /* @__PURE__ */ TaggedError("ValidatorError")<{
  cause: unknown;
  message: string;
}> {}

function validatorError(cause: unknown): ValidatorError {
  return new ValidatorError({ message: "Schema validation could not complete", cause });
}

/**
 * Validate unknown input synchronously with a [Standard Schema](https://standardschema.dev).
 *
 * @param schema - The validator, such as a Zod or Valibot schema.
 * @param input - The value to validate.
 * @param options - Optional vendor settings forwarded to the validator.
 * @returns The validated output, a {@link SchemaError} for reported issues, or an
 * {@link AsyncSchemaError} if the validator returned a promise.
 * A thrown exception becomes a {@link ValidatorError} with its original cause.
 *
 * @example
 * ```ts
 * import { Schema } from "@d4ario0/stdx";
 * import * as z from "zod";
 *
 * const Length = z.string().transform(text => text.length);
 * const result = Schema.parse(Length, "hello");
 * if (result.ok) console.log(result.value); // 5
 * ```
 *
 * @category validation
 */
export function parse<S extends StandardSchemaV1>(
  schema: S,
  input: unknown,
  options?: StandardSchemaV1.Options,
): Result<InferOutput<S>, SchemaError | AsyncSchemaError | ValidatorError>;
export function parse(
  schema: StandardSchemaV1,
  input: unknown,
  options?: StandardSchemaV1.Options,
): Result<unknown, SchemaError | AsyncSchemaError | ValidatorError> {
  return Result.try(() => {
    const result = validate(schema, input, options);
    if (result instanceof Promise) {
      // Validation already started. Observe any rejection before discarding the promise.
      void result.catch(() => {});
      return Result.error(new AsyncSchemaError({
        message: "Schema validates asynchronously; use Schema.parseAsync",
      }));
    }
    return result;
  }, validatorError);
}

/**
 * Validate unknown input with either a synchronous or asynchronous schema.
 *
 * @param schema - A Standard Schema v1 validator.
 * @param input - The value to validate.
 * @param options - Optional vendor settings forwarded to the validator.
 * @returns An {@link AsyncResult} containing the validated output or a {@link SchemaError}.
 * Exceptions and promise rejections become a {@link ValidatorError} with the original cause.
 *
 * @example
 * ```ts
 * import { Schema } from "@d4ario0/stdx";
 * import * as v from "valibot";
 *
 * const User = v.object({ name: v.string() });
 * const name = await Schema.parseAsync(User, { name: "Ada" }).map(user => user.name);
 * if (name.ok) console.log(name.value); // "Ada"
 * ```
 *
 * @category validation
 */
export function parseAsync<S extends StandardSchemaV1>(
  schema: S,
  input: unknown,
  options?: StandardSchemaV1.Options,
): AsyncResult<InferOutput<S>, SchemaError | ValidatorError>;
export function parseAsync(
  schema: StandardSchemaV1,
  input: unknown,
  options?: StandardSchemaV1.Options,
): AsyncResult<unknown, SchemaError | ValidatorError> {
  return Result.try(async () => validate(schema, input, options), validatorError);
}
