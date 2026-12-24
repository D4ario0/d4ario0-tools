/**
 * Build storage keys from `[namespace, name, ...segments]` tuples that carry their
 * value type and default TTL. {@link defineKey} makes one key family, {@link TupleKeyring}
 * types a whole slice from a union of {@link KeySpec}s, and {@link KeyRegistry} rejects
 * duplicate families. Each segment is percent-encoded before joining with `:`, so a
 * segment containing `:` cannot collide with another key.
 *
 * @example
 * ```ts
 * import { defineKey } from "@d4ario0/stdx/unstable";
 *
 * const userProfile = defineKey<[userId: string], { name: string }>({
 *   namespace: "user",
 *   name: "profile",
 *   ttlSeconds: 300,
 * });
 * userProfile("a:b").key; // "user:profile:a%3Ab"
 * ```
 * @module
 */
import { Result } from "../../Result.ts";
import { DuplicateKeyError } from "./PersistenceError.ts";

/**
 * A key before serialization.
 * @category types
 */
export type KeyTuple = readonly [namespace: string, name: string, ...segments: string[]];

declare const valueType: unique symbol;

/**
 * A serialized key bound to the type of value stored under it.
 * @category types
 */
export interface BoundKey<Value> {
  readonly key: string;
  readonly tuple: KeyTuple;
  /** Default TTL used by `cacheAside` when the call does not pass one. */
  readonly ttlSeconds?: number;
  /** Phantom marker. Never set at runtime. */
  readonly [valueType]?: (value: Value) => Value;
}

/**
 * Value type carried by a {@link BoundKey}.
 * @category types
 */
export type KeyValue<K> = K extends BoundKey<infer Value> ? Value : never;

/**
 * Join a tuple into a storage key, percent-encoding each segment.
 * Empty segments are kept: `["a", "b", ""]` serializes to `"a:b:"`.
 *
 * @category conversion
 */
export const serializeKey = (tuple: KeyTuple): string => tuple.map(encodeURIComponent).join(":");

/**
 * Split a key produced by {@link serializeKey} back into its segments.
 * @category conversion
 */
export const parseKey = (key: string): string[] => key.split(":").map(decodeURIComponent);

/**
 * Options for {@link defineKey}.
 * @category configuration
 */
export interface KeyOptions {
  readonly namespace: string;
  readonly name: string;
  readonly ttlSeconds?: number;
}

/**
 * Factory returned by {@link defineKey}. Call it with the dynamic segments.
 * @category types
 */
export interface KeyFactory<Args extends readonly string[], Value> extends KeyOptions {
  (...segments: Args): BoundKey<Value>;
  /** `namespace:name`, used for TTL tables and duplicate detection. */
  readonly template: string;
}

/**
 * Define a key family. Supply both type arguments: the dynamic segment tuple and the value type.
 *
 * @example
 * ```ts
 * import { defineKey } from "@d4ario0/stdx/unstable";
 *
 * const session = defineKey<[sessionId: string], { userId: string }>({ namespace: "auth", name: "session" });
 * session("s1").key; // "auth:session:s1"
 * ```
 * @category construction
 */
export function defineKey<Args extends readonly string[], Value>(options: KeyOptions): KeyFactory<Args, Value> {
  const { namespace, name, ttlSeconds } = options;
  const factory = (...segments: Args): BoundKey<Value> => {
    const tuple: KeyTuple = [namespace, name, ...segments];
    return ttlSeconds === undefined
      ? { key: serializeKey(tuple), tuple }
      : { key: serializeKey(tuple), tuple, ttlSeconds };
  };
  // `name` is a non-writable own property of functions, so Object.assign cannot set it.
  Object.defineProperty(factory, "name", { value: name });
  return Object.assign(factory, { namespace, ttlSeconds, template: serializeKey([namespace, name]) });
}

/**
 * Declare one key family of a slice: its tuple shape and value type. Type-only.
 *
 * @example
 * ```ts
 * import type { KeySpec } from "@d4ario0/stdx/unstable";
 *
 * type Specs =
 *   | KeySpec<["user", "profile", userId: string], { name: string }>
 *   | KeySpec<["user", "flags", userId: string], string[]>;
 * ```
 * @category types
 */
export interface KeySpec<Tuple extends KeyTuple, Value> {
  readonly tuple: Tuple;
  readonly value: Value;
}

/**
 * Any {@link KeySpec}.
 * @category types
 */
export type AnyKeySpec = KeySpec<KeyTuple, any>;

/**
 * `namespace:name` for every family in `Specs`.
 * @category types
 */
export type KeyGroup<Specs extends AnyKeySpec> = Specs extends KeySpec<infer T, any> ? `${T[0]}:${T[1]}` : never;

/**
 * TTL in seconds per family in `Specs`. Omit a group for backends that do not expire
 * entries; its keys carry no TTL. An unknown group fails to compile.
 * @category types
 */
export type TTLTable<Specs extends AnyKeySpec> = { readonly [G in KeyGroup<Specs>]?: number };

/**
 * Value type stored under `Tuple` according to `Specs`.
 * @category types
 */
export type SpecValue<Specs extends AnyKeySpec, Tuple extends KeyTuple> = Specs extends KeySpec<infer T, infer V>
  ? Tuple extends T
    ? V
    : never
  : never;

/**
 * Turns tuples into {@link BoundKey}s for a declared slice, applying the slice's TTL table.
 * Without a table, or for a group it omits, keys carry no TTL.
 *
 * @example
 * ```ts
 * import { TupleKeyring, type KeySpec } from "@d4ario0/stdx/unstable";
 *
 * type Specs = KeySpec<["user", "profile", userId: string], { name: string }>;
 * const keys = new TupleKeyring<Specs>({ "user:profile": 300 });
 * keys.key(["user", "profile", "42"]).ttlSeconds; // 300
 * ```
 * @category construction
 */
export class TupleKeyring<Specs extends AnyKeySpec> {
  readonly ttl: TTLTable<Specs>;

  constructor(ttl: TTLTable<Specs> = {}) {
    this.ttl = ttl;
  }

  /** Bind a tuple to its value type and group TTL. */
  key<const Tuple extends Specs["tuple"]>(tuple: Tuple): BoundKey<SpecValue<Specs, Tuple>> {
    const group = serializeKey([tuple[0], tuple[1]]) as KeyGroup<Specs>;
    const ttlSeconds = (this.ttl as Record<string, number | undefined>)[group];
    const key = serializeKey(tuple);
    return ttlSeconds === undefined ? { key, tuple } : { key, tuple, ttlSeconds };
  }
}

/**
 * Tracks `namespace:name` templates and their TTLs to catch duplicate definitions.
 * Register families only, never dynamic keys, so memory stays bounded.
 *
 * @category construction
 */
export class KeyRegistry {
  readonly #templates = new Map<string, number | undefined>();

  /**
   * Define a key family and record its template.
   *
   * @returns `DuplicateKeyError` when the template was already registered.
   */
  define<Args extends readonly string[], Value>(
    options: KeyOptions,
  ): Result<KeyFactory<Args, Value>, DuplicateKeyError> {
    const template = serializeKey([options.namespace, options.name]);
    if (this.#templates.has(template)) {
      return Result.error(new DuplicateKeyError({ template, message: `Key "${template}" is already defined` }));
    }
    this.#templates.set(template, options.ttlSeconds);
    return Result.ok(defineKey<Args, Value>(options));
  }

  /** Registered templates with their default TTLs. */
  entries(): ReadonlyMap<string, number | undefined> {
    return new Map(this.#templates);
  }
}
