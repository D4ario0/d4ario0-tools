/**
 * Read, write and delete string values by key with optional expiry, over callbacks an adapter
 * injects. Build a store with {@link KeyValueStore.make}; every operation returns a `Result`
 * and adapter rejections become failures. `take` and `setIfAbsent` exist on the store only
 * when the adapter provides them. TTLs are whole seconds. {@link MemoryAdapter} is the
 * in-process reference adapter.
 *
 * @example
 * ```ts
 * import { KeyValueStore, MemoryAdapter } from "@d4ario0/stdx/Unstable";
 *
 * const winners = KeyValueStore.make("LotteryWinnersKV", MemoryAdapter());
 * await winners.set("ticket:1", "ada", 60);
 * const ticket = await winners.get("ticket:1"); // Result<string, NotPresentError | Error>
 * ```
 * @module
 */
import { Result, type AsyncResult } from "../../Result.ts";
import { isInteger } from "../../Num.ts";
import {
  parseAsync,
  type InferOutput,
  type SchemaError,
  type StandardSchemaV1,
  type ValidatorError,
} from "../../Schema.ts";
import { InvalidTtlError, NotPresentError } from "./PersistenceError.ts";

type NativeError = Error;

/** Resolve the value, or `null` when the key is missing or expired. */
type GetFn = (key: string) => Promise<string | null>;
/** Store a value, replacing any previous one. `ttl` is whole seconds; omit it to keep the entry until deleted. */
type SetFn = (key: string, value: string, ttl?: number) => Promise<void>;
/** Remove the key. Deleting a missing key succeeds. */
type DeleteFn = (key: string) => Promise<void>;
type ListKeysFn = () => Promise<readonly string[]>;
/** Read and remove the key in one step, or resolve `null` when it is missing. */
type TakeFn = (key: string) => Promise<string | null>;
/** Store only when the key is missing. Resolve `true` when this call wrote the value. */
type SetIfAbsentFn = (key: string, value: string, ttl?: number) => Promise<boolean>;

/**
 * Callbacks an adapter provides. `get`, `set`, `delete` and `listKeys` are required.
 * `take` and `setIfAbsent` are optional, and {@link KeyValueStore.make} removes the matching
 * methods from the store type when they are omitted.
 *
 * @category configuration
 */
export type KeyValueStoreArgs = {
  get: GetFn;
  set: SetFn;
  delete: DeleteFn;
  listKeys: ListKeysFn;
  take?: TakeFn;
  setIfAbsent?: SetIfAbsentFn;
};

type Read<Err> = {
  (key: string): AsyncResult<string, NotPresentError | Err>;
  <S extends StandardSchemaV1>(
    key: string,
    schema: S,
  ): AsyncResult<InferOutput<S>, NotPresentError | SchemaError | ValidatorError | Err>;
};

type Core<Tag extends string> = {
  readonly _tag: Tag;
  /** Read a value. With a schema, the stored string is validated and the parsed output returned. */
  get: Read<NativeError>;
  /** Store a value. Fails with {@link InvalidTtlError} when `ttl` is not an integer. */
  set(key: string, value: string, ttl?: number): AsyncResult<void, InvalidTtlError | NativeError>;
  delete(key: string): AsyncResult<void, NativeError>;
  listKeys(): AsyncResult<readonly string[], NativeError>;
};

/**
 * The store returned by {@link KeyValueStore.make}, typed by its tag and the adapter args.
 *
 * @category types
 */
export type KeyValueStore<
  Tag extends string = string,
  A extends KeyValueStoreArgs = KeyValueStoreArgs,
> = Core<Tag> &
  (A extends { take: TakeFn } ? { take: Read<NativeError> } : {}) &
  (A extends { setIfAbsent: SetIfAbsentFn }
    ? {
        setIfAbsent(
          key: string,
          value: string,
          ttl?: number,
        ): AsyncResult<boolean, InvalidTtlError | NativeError>;
      }
    : {});

/**
 * Build a key-value store from a tag and adapter callbacks. The tag becomes `_tag`, so distinct
 * stores have distinct types. A missing key is a `NotPresentError`, not a `null` value.
 *
 * @example
 * ```ts
 * import { KeyValueStore, MemoryAdapter } from "@d4ario0/stdx/Unstable";
 *
 * const winners = KeyValueStore.make("LotteryWinnersKV", MemoryAdapter());
 * await winners.get("ticket:1"); // Err(NotPresentError) until set
 * ```
 *
 * @category construction
 */
export const KeyValueStore = {
  make<const Tag extends string, const A extends KeyValueStoreArgs>(
    tag: Tag,
    args: A,
  ): KeyValueStore<Tag, A> {
    const ttlError = (ttl?: number) =>
      ttl !== undefined && !isInteger(ttl) ? new InvalidTtlError({ message: "ttl must be whole seconds" }) : undefined;

    const read = (fn: () => Promise<string | null>, schema?: StandardSchemaV1) =>
      Result.try(async () => {
        const raw = await fn();
        if (raw === null) return Result.error(new NotPresentError({ message: "No value for key" }));
        if (!schema) return Result.ok(raw);
        return await parseAsync(schema, raw);
      });

    const write = <R>(ttl: number | undefined, fn: () => Promise<R>) =>
      Result.try(async () => {
        const error = ttlError(ttl);
        return error ? Result.error(error) : Result.ok(await fn());
      });

    const store: Record<string, unknown> = {
      _tag: tag,
      get: (key: string, schema?: StandardSchemaV1) => read(() => args.get(key), schema),
      set: (key: string, value: string, ttl?: number) => write(ttl, () => args.set(key, value, ttl)),
      delete: (key: string) => Result.try(() => args.delete(key)),
      listKeys: () => Result.try(() => args.listKeys()),
    };

    if (args.take) {
      const take = args.take;
      store.take = (key: string, schema?: StandardSchemaV1) => read(() => take(key), schema);
    }

    if (args.setIfAbsent) {
      const setIfAbsent = args.setIfAbsent;
      store.setIfAbsent = (key: string, value: string, ttl?: number) =>
        write(ttl, () => setIfAbsent(key, value, ttl));
    }

    return store as KeyValueStore<Tag, A>;
  },
};
