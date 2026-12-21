/**
 * Wrap a secret so string, JSON and console output show `REDACTED` instead of the value.
 * Create one with {@link make}, read it back at a trusted boundary with {@link value} and drop
 * it with {@link wipe}.
 *
 * This reduces accidental leaks in logs and diagnostics. It is not protection against code that
 * can call {@link value}, and it does not erase copies of the original value held elsewhere.
 * Reading a wiped value is a defect and raises a `Panic`.
 *
 * @example
 * ```ts
 * import { Redacted } from "@d4ario0/stdx";
 *
 * const apiKey = Redacted.make("sk-123", { label: "api" });
 * String(apiKey);               // "REDACTED:api"
 * JSON.stringify({ apiKey });   // '{"apiKey":"REDACTED:api"}'
 * Redacted.value(apiKey);       // "sk-123"
 * ```
 * @module
 */
import { equalsConstantTime } from "../Bytes.ts";
import { equals as structuralEquals } from "../Equals.ts";
import { Panic } from "../_internal/panic.ts";
import { encode } from "../Encoding/Utf8.ts";
import { symbol as redactable } from "./Redactable.ts";

const inspect = Symbol.for("nodejs.util.inspect.custom");

declare const secret: unique symbol;

/**
 * A wrapped secret. Its string, JSON and inspection output is the placeholder.
 *
 * @category types
 */
export interface Redacted<out T = string> {
  /** Type-only marker for the wrapped value. Not present at runtime; makes `T` part of the shape. */
  readonly [secret]: T;
  /** The label shown after the placeholder, if one was given. */
  readonly label: string | undefined;
  /** The placeholder text, `REDACTED` unless overridden. */
  toString(): string;
  toJSON(): string;
}

/**
 * Options for {@link make}.
 *
 * @category types
 */
export interface Options {
  /** Names the secret in output: `REDACTED:label`. */
  readonly label?: string;
  /** Replaces the default `REDACTED` text. */
  readonly placeholder?: string;
}

class Box<T> implements Redacted<T> {
  declare readonly [secret]: T;
  #value: T | undefined;
  #wiped = false;
  readonly label: string | undefined;
  readonly #placeholder: string;

  constructor(value: T, options: Options | undefined) {
    this.#value = value;
    this.label = options?.label || undefined;
    this.#placeholder = options?.placeholder ?? "REDACTED";
  }

  static reveal<T>(box: Box<T>): T {
    if (box.#wiped) throw new Panic("Redacted.value: the value was wiped", undefined);
    return box.#value as T;
  }

  static wipe(box: Box<unknown>, zero: boolean): boolean {
    if (box.#wiped) return false;
    if (zero && ArrayBuffer.isView(box.#value)) {
      new Uint8Array(box.#value.buffer, box.#value.byteOffset, box.#value.byteLength).fill(0);
    }
    box.#value = undefined;
    box.#wiped = true;
    return true;
  }

  static wiped(box: Box<unknown>): boolean {
    return box.#wiped;
  }

  toString(): string {
    return this.label ? `${this.#placeholder}:${this.label}` : this.#placeholder;
  }

  toJSON(): string {
    return this.toString();
  }

  [redactable](): string {
    return this.toString();
  }

  [inspect](): string {
    return this.toString();
  }
}

/**
 * Whether a value was created by {@link make}.
 *
 * @category inspection
 */
export const isRedacted = (u: unknown): u is Redacted<unknown> => u instanceof Box;

/**
 * Wrap a secret. With no options the output is `REDACTED`.
 *
 * @param options - `label` names the secret in output, `placeholder` replaces the text.
 * @example
 * ```ts
 * import { Redacted } from "@d4ario0/stdx";
 *
 * const password = Redacted.make("hunter2");
 * `${password}`; // "REDACTED"
 * ```
 * @category construction
 */
export const make = <T>(value: T, options?: Options): Redacted<T> => new Box(value, options);

/**
 * Read the wrapped value. Call it only where the secret is actually needed.
 *
 * @throws {@link Panic} if the value was wiped.
 * @category consumption
 */
export const value = <T>(self: Redacted<T>): T => Box.reveal(self as Box<T>);

/**
 * Read a value that may or may not be wrapped. For APIs that accept a secret either plain or
 * as `Redacted`: unwrap it once, where the secret is actually used.
 *
 * @param input - A plain value, or a `Redacted` holding one.
 * @returns The plain value.
 * @throws {@link Panic} if `input` is a wiped `Redacted`.
 * @example
 * ```ts
 * import { Redacted } from "@d4ario0/stdx";
 *
 * function login(password: string | Redacted.Redacted<string>) {
 *   const plain = Redacted.reveal(password); // works for both
 * }
 * ```
 * @category consumption
 */
export const reveal = <T>(input: T | Redacted<T>): T =>
  (isRedacted(input) ? value(input as Redacted<T>) : input) as T;

/**
 * Drop the stored value so later {@link value} calls fail. With `zero: true`, a `Uint8Array` (or
 * other typed array) value is also overwritten with zeros, which affects every reference to it.
 *
 * @returns `true` if this call wiped the value, `false` if it was already wiped.
 * @example
 * ```ts
 * import { Redacted } from "@d4ario0/stdx";
 *
 * const key = Redacted.make(new Uint8Array([1, 2, 3]));
 * Redacted.wipe(key, { zero: true }); // true
 * ```
 * @category updates
 */
export const wipe = (self: Redacted<unknown>, options?: { readonly zero?: boolean }): boolean =>
  Box.wipe(self as Box<unknown>, options?.zero ?? false);

/**
 * Whether a value has been wiped.
 *
 * @category inspection
 */
export const isWiped = (self: Redacted<unknown>): boolean => Box.wiped(self as Box<unknown>);

/**
 * Compare two secrets without revealing either at the call site. Strings and byte arrays use a
 * constant-time comparison (see `Bytes.equalsConstantTime` for its limits), and other values use
 * `isEqual`, which defaults to structural `Equal.equals`.
 *
 * @throws {@link Panic} if either value was wiped.
 * @category comparison
 */
export const equals = <T>(
  a: Redacted<T>,
  b: Redacted<T>,
  isEqual: (x: T, y: T) => boolean = structuralEquals,
): boolean => {
  const x: unknown = value(a);
  const y: unknown = value(b);
  if (x instanceof Uint8Array && y instanceof Uint8Array) return equalsConstantTime(x, y);
  if (typeof x === "string" && typeof y === "string") return equalsConstantTime(encode(x), encode(y));
  return isEqual(x as T, y as T);
};
