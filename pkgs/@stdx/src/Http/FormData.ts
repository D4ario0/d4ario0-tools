/**
 * Work with the platform's `FormData` as immutable values. `fromRecord` builds a form from a plain record (an
 * array value repeats the field, a `File` stays a `File`), `toRecord` groups a form back into arrays, and
 * `set`, `append`, `remove` and `merge` return a new form and leave the input alone. Repeated fields keep their
 * order.
 *
 * Read single values with `getString`, `getFile` and their plural forms, which return the first matching
 * type or `undefined`. To validate a whole form against a schema, use `decode` or `decodeAsync`: every present
 * key holds an array, even for one value, so `title` is `string[]`. To send a form, pass it as the `body` of an
 * `HttpClient` request and leave the `content-type` unset so `fetch` adds the multipart boundary.
 *
 * @example
 * ```ts
 * import { FormData } from "@d4ario0/stdx";
 *
 * const form = FormData.fromRecord({ title: "Notes", tag: ["a", "b"] });
 * const next = FormData.append(form, "tag", "c");
 * FormData.getStrings(next, "tag"); // ["a", "b", "c"]
 * ```
 *
 * @module
 */
import * as Schema from "../Schema.ts";

/**
 * Native field values. FormData converts a plain Blob to a File.
 * @category types
 */
export type Field = string | Blob;
/**
 * Map field names to individual values or repeated values.
 * @category types
 */
export type Fields = Readonly<Record<string, Field | readonly Field[]>>;

/**
 * The platform `FormData` class. Importing this module shadows the global name, so reach the
 * class here: `new FormData.Native()`, `z.instanceof(FormData.Native)`.
 * @example
 * ```ts
 * const form = new FormData.Native();
 * form instanceof FormData.Native; // true
 * ```
 * @category construction
 */
export const Native: typeof globalThis.FormData = globalThis.FormData;
/** An instance of the platform `FormData` class. */
export type Native = globalThis.FormData;

/**
 * Build a native form. Arrays produce repeated fields and empty arrays add nothing.
 * @category construction
 */
export function fromRecord(fields: Fields): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) form.append(name, item);
  }
  return form;
}

/**
 * Group fields by name. Even a single value is an array, as in Url.UrlParams.toRecord.
 * @category conversion
 */
export function toRecord(form: FormData): Record<string, (string | File)[]> {
  const fields: Record<string, (string | File)[]> = Object.create(null);
  for (const [name, value] of form) (fields[name] ??= []).push(value);
  return fields;
}

/**
 * Return the first text field of this name, including an empty string, or `undefined` if absent.
 * @category inspection
 */
export const getString = (form: FormData, name: string): string | undefined =>
  form.getAll(name).find(value => typeof value === "string");

/**
 * Return all text values of this name in submission order.
 * @category inspection
 */
export const getStrings = (form: FormData, name: string): string[] =>
  form.getAll(name).filter(value => typeof value === "string");

/**
 * Return the first file of this name, including an empty file, or `undefined` if absent.
 * @category inspection
 */
export const getFile = (form: FormData, name: string): File | undefined =>
  form.getAll(name).find(value => typeof value !== "string");

/**
 * Return all files of this name in submission order.
 * @category inspection
 */
export const getFiles = (form: FormData, name: string): File[] =>
  form.getAll(name).filter(value => typeof value !== "string");

/**
 * Concatenate forms in order, retaining every occurrence of duplicate names.
 * @category updates
 */
export function merge(...forms: readonly FormData[]): FormData {
  const result = new FormData();
  for (const form of forms) {
    for (const [name, value] of form) result.append(name, value);
  }
  return result;
}

/**
 * Replace all occurrences at the first occurrence's position, or add a new field.
 * @category updates
 */
export function set(form: FormData, name: string, value: Field): FormData {
  const next = merge(form);
  next.set(name, value);
  return next;
}

/**
 * Add one more value at the end of a copy.
 * @category updates
 */
export function append(form: FormData, name: string, value: Field): FormData {
  const next = merge(form);
  next.append(name, value);
  return next;
}

/**
 * Remove every occurrence of the named field from a copy.
 * @category updates
 */
export function remove(form: FormData, name: string): FormData {
  const next = merge(form);
  next.delete(name);
  return next;
}

/**
 * Validate grouped fields with a synchronous Standard Schema.
 *
 * @returns The validated value, `SchemaError` for reported issues, `AsyncSchemaError`
 *   for a promise, or `ValidatorError` if validation throws.
 * @category validation
 */
export const decode = <S extends Schema.StandardSchemaV1>(schema: S, form: FormData) =>
  Schema.parse(schema, toRecord(form));

/**
 * Validate grouped fields with a synchronous or asynchronous Standard Schema.
 *
 * @returns The validated value, `SchemaError` for reported issues, or `ValidatorError` if validation throws or rejects.
 * @category validation
 */
export const decodeAsync = <S extends Schema.StandardSchemaV1>(schema: S, form: FormData) =>
  Schema.parseAsync(schema, toRecord(form));
