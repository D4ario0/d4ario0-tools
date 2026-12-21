/**
 * `KeyValueStore` adapter over Web Storage: `localStorage` by default, or any `Storage` such as
 * `sessionStorage`.
 *
 * Every key lives under `prefix`, so several stores and unrelated code can share one origin's
 * storage; `listKeys` only returns this prefix. Values are saved as a small JSON envelope with
 * their expiry, because Web Storage has none. Expired entries are removed when read or listed.
 *
 * Web Storage is synchronous and shared by every tab of the origin. `take` and `setIfAbsent` are
 * atomic within one page, but two tabs can still interleave a read and a write.
 * `QuotaExceededError` and other host failures become store failures.
 *
 * @example
 * ```ts
 * import { KeyValueStore } from "@d4ario0/stdx/Unstable";
 * import { KeyValueAdapterLocalStorage } from "@d4ario0/stdx/Unstable/Runtime/Browser";
 *
 * const drafts = KeyValueStore.make("Drafts", KeyValueAdapterLocalStorage("drafts:"));
 * await drafts.set("post:1", "Hello", 24 * 60 * 60);
 * ```
 * @module
 */
import { Clock } from "../../../Async/index.ts";
import { Panic } from "../../../Data/TaggedErrors.ts";
import { Json } from "../../../Encoding/index.ts";
import type { KeyValueStoreArgs } from "../../Storage/KeyValueStore.ts";

/**
 * Options for {@link KeyValueAdapterLocalStorage}.
 * @category configuration
 */
export interface KeyValueAdapterLocalStorageOptions {
  /** Defaults to `globalThis.localStorage`. Pass `sessionStorage` for per-tab data. */
  readonly storage?: Storage;
  /** Source of wall-clock time. Defaults to `Clock.system`; pass `Clock.manual()` in tests. */
  readonly clock?: Pick<Clock.Clock, "now">;
}

/** `v` is the value, `e` the expiry in epoch milliseconds or `null` for none. */
type Envelope = { v: string; e: number | null };

const isEnvelope = (value: unknown): value is Envelope =>
  typeof value === "object" && value !== null &&
  typeof (value as Envelope).v === "string" &&
  ((value as Envelope).e === null || typeof (value as Envelope).e === "number");

/**
 * Create the adapter. `prefix` must be non-empty, so the store never lists or reads keys it did
 * not write. A value under the prefix that is not an envelope fails the read instead of being
 * guessed at.
 *
 * @throws `Panic` when `prefix` is empty or no `Storage` is available.
 * @category construction
 */
export function KeyValueAdapterLocalStorage(
  prefix: string,
  options: KeyValueAdapterLocalStorageOptions = {},
): Required<KeyValueStoreArgs> {
  if (prefix === "") throw new Panic("KeyValueAdapterLocalStorage: prefix must not be empty", undefined);
  const storage = options.storage ?? (globalThis as { localStorage?: Storage }).localStorage;
  if (!storage) throw new Panic("KeyValueAdapterLocalStorage: no localStorage in this runtime; pass options.storage", undefined);
  const clock = options.clock ?? Clock.system;
  const now = () => clock.now().epochMilliseconds;

  /** The live value, removing it when expired. */
  const read = (key: string): string | null => {
    const name = prefix + key;
    const raw = storage.getItem(name);
    if (raw === null) return null;
    const parsed = Json.parse(raw).getOrNull();
    if (!isEnvelope(parsed)) throw new Error(`Value under ${name} was not written by KeyValueAdapterLocalStorage`);
    if (parsed.e !== null && parsed.e <= now()) {
      storage.removeItem(name);
      return null;
    }
    return parsed.v;
  };

  const write = (key: string, value: string, ttl?: number) => {
    const envelope: Envelope = { v: value, e: ttl === undefined ? null : now() + ttl * 1000 };
    storage.setItem(prefix + key, Json.stringify(envelope).getOrThrow());
  };

  const ownKeys = () => {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const name = storage.key(i);
      if (name?.startsWith(prefix)) keys.push(name.slice(prefix.length));
    }
    return keys;
  };

  return {
    get: async key => read(key),
    set: async (key, value, ttl) => write(key, value, ttl),
    delete: async key => storage.removeItem(prefix + key),
    // Collect first: removing expired entries while iterating would shift the indexes.
    listKeys: async () => ownKeys().filter(key => read(key) !== null),
    take: async key => {
      const value = read(key);
      storage.removeItem(prefix + key);
      return value;
    },
    setIfAbsent: async (key, value, ttl) => {
      if (read(key) !== null) return false;
      write(key, value, ttl);
      return true;
    },
  };
}
