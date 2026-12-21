/**
 * Assertions for `Result` values, for any test runner that reports thrown errors (Vitest, `node:test`, Bun,
 * Deno). `assertOk` and `assertError` check the variant and, if you pass an expected value, deep-compare it; they
 * narrow the type so the next line can read `value` or `error`. `unwrap` and `unwrapError` return the payload or
 * throw an `AssertionError`.
 *
 * `deepEqual` compares by content, including `Date`, `RegExp`, `Map`, `Set`, typed arrays and errors, which
 * `Equals.equals` compares by identity.
 *
 * @example
 * ```ts
 * import { Result } from "@d4ario0/stdx";
 *
 * import { assertOk } from "@d4ario0/stdx/Testing";
 * assertOk(Result.ok(42), 42); // passes
 * ```
 *
 * @module
 */
import type { Result } from "./Result.ts";
import { isEqual, symbol as equalSymbol } from "./Equals.ts";
import { isError } from "./Data/TaggedErrors.ts";

/**
 * Thrown by the assertions in this module. `actual` and `expected` let runners such as
 * Vitest render a diff.
 *
 * @category errors
 */
export class AssertionError extends Error {
  override readonly name = "AssertionError";
  readonly actual: unknown;
  readonly expected: unknown;
  readonly operator: string;

  constructor(message: string, props: { actual?: unknown; expected?: unknown; operator: string }) {
    super(message);
    this.actual = props.actual;
    this.expected = props.expected;
    this.operator = props.operator;
  }
}

const ownKeys = (v: object) =>
  Reflect.ownKeys(v).filter(k => Object.prototype.propertyIsEnumerable.call(v, k));

/**
 * Strict deep equality in the spirit of `node:assert` `deepStrictEqual`: primitives use
 * `Object.is`, prototypes must match, and own enumerable keys (including symbols) are compared.
 * Errors also compare `name`, `message` and `cause`. Dates, RegExps, Maps, Sets, typed arrays
 * and values implementing the `Equals` protocol compare by content. Cycles are supported.
 *
 * @category comparison
 */
export function deepEqual(left: unknown, right: unknown): boolean {
  const seen = new WeakMap<object, WeakSet<object>>();
  const eq = (a: unknown, b: unknown): boolean => {
    if (Object.is(a, b)) return true;
    if (typeof a !== "object" || !a || typeof b !== "object" || !b) return false;
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    const pairs = seen.get(a);
    if (pairs?.has(b)) return true;
    if (pairs) pairs.add(b);
    else seen.set(a, new WeakSet([b]));

    if (isEqual(a)) return a[equalSymbol](b, eq);
    if (a instanceof Date) return Object.is(a.getTime(), (b as Date).getTime());
    if (a instanceof RegExp) return String(a) === String(b);
    if (ArrayBuffer.isView(a)) {
      const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
      const y = new Uint8Array((b as ArrayBufferView).buffer, (b as ArrayBufferView).byteOffset, (b as ArrayBufferView).byteLength);
      return x.length === y.length && x.every((byte, i) => byte === y[i]);
    }
    if (a instanceof Map) {
      const m = b as Map<unknown, unknown>;
      if (a.size !== m.size) return false;
      for (const [k, v] of a) if (!m.has(k) || !eq(v, m.get(k))) return false;
    } else if (a instanceof Set) {
      const t = b as Set<unknown>;
      if (a.size !== t.size) return false;
      for (const v of a) {
        if (t.has(v)) continue;
        if (typeof v !== "object" || v === null) return false;
        let found = false;
        for (const w of t) if (eq(v, w)) { found = true; break; }
        if (!found) return false;
      }
    } else if (isError(a)) {
      const e = b as Error;
      if (a.name !== e.name || a.message !== e.message || !eq(a.cause, e.cause)) return false;
    }
    if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
    const ka = ownKeys(a);
    const kb = ownKeys(b);
    return ka.length === kb.length && ka.every(k =>
      Object.prototype.propertyIsEnumerable.call(b, k) && eq(Reflect.get(a, k), Reflect.get(b, k))
    );
  };
  return eq(left, right);
}

/** Best-effort single-line rendering for assertion messages. */
function format(value: unknown): string {
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(value, (_key, v: unknown) => {
      if (typeof v === "bigint") return `${v}n`;
      if (typeof v === "symbol" || typeof v === "function" || v === undefined) return String(v);
      if (typeof v !== "object" || v === null) return v;
      if (seen.has(v)) return "[Circular]";
      seen.add(v);
      if (isError(v)) return { ...v, name: v.name, message: v.message };
      if (v instanceof Map) return { Map: [...v] };
      if (v instanceof Set) return { Set: [...v] };
      return v;
    }) ?? String(value);
  } catch {
    return String(value);
  }
}

function assertDeepEqual(actual: unknown, expected: unknown): void {
  if (!deepEqual(actual, expected)) {
    throw new AssertionError(`Expected values to be strictly deep-equal:\n  actual:   ${format(actual)}\n  expected: ${format(expected)}`, {
      actual, expected, operator: "deepEqual",
    });
  }
}

function fail(message: string, actual: unknown): never {
  throw new AssertionError(message, { actual, operator: "fail" });
}

type Outcome = Result<any, any>;

/**
 * Assert success and, if supplied, deep-compare the value (including explicit undefined).
 *
 * @throws `AssertionError` if the result has the wrong variant or the expected payload differs.
 *
 * @category assertions
 */
export function assertOk<R extends Outcome>(
  result: R,
  expected?: Result.InferValue<R>,
): asserts result is R & { readonly ok: true } {
  if (!result.ok) fail(`Expected Ok, received Error: ${format(result.error)}`, result.error);
  if (arguments.length > 1) assertDeepEqual(result.value, expected);
}

/**
 * Assert failure and, if supplied, deep-compare the error.
 *
 * @throws `AssertionError` if the result has the wrong variant or the expected payload differs.
 *
 * @category assertions
 */
export function assertError<R extends Outcome>(
  result: R,
  expected?: Result.InferError<R>,
): asserts result is R & { readonly ok: false } {
  if (result.ok) fail(`Expected Error, received Ok: ${format(result.value)}`, result.value);
  if (arguments.length > 1) assertDeepEqual(result.error, expected);
}

/**
 * Return the success value or fail the test with the unexpected error.
 *
 * @throws `AssertionError` if the result has the wrong variant.
 *
 * @category assertions
 */
export function unwrap<R extends Outcome>(result: R): Result.InferValue<R> {
  assertOk(result);
  return result.value;
}

/**
 * Return the error or fail the test with the unexpected success value.
 *
 * @throws `AssertionError` if the result has the wrong variant.
 *
 * @category assertions
 */
export function unwrapError<R extends Outcome>(result: R): Result.InferError<R> {
  assertError(result);
  return result.error;
}
