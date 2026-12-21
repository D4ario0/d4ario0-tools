/**
 * `KeyValueStore` adapter over a Cloudflare Workers KV binding (`env.CACHE`).
 *
 * Workers KV is eventually consistent: a write can take 60 seconds or more to reach other
 * locations, and a location may serve a cached older value meanwhile. It fits caches, sessions and
 * configuration, not counters, locks or anything needing read-after-write across locations. So
 * this adapter provides no `take` or `setIfAbsent`: KV cannot make them atomic. Use a Durable
 * Object for those.
 *
 * KV expires entries itself and requires TTLs of at least 60 seconds; shorter TTLs fail the write.
 *
 * @example
 * ```ts
 * import { KeyValueStore } from "@d4ario0/stdx/Unstable";
 * import { KeyValueAdapterWorkersKV } from "@d4ario0/stdx/Unstable/Runtime/Cloudflare";
 *
 * export default {
 *   async fetch(request: Request, env: { CACHE: KVNamespace }) {
 *     const pages = KeyValueStore.make("Pages", KeyValueAdapterWorkersKV(env.CACHE, { prefix: "pages:" }));
 *     const cached = await pages.get(new URL(request.url).pathname);
 *     return new Response(cached.getOrNull() ?? "miss");
 *   },
 * };
 * ```
 * @module
 */
import type { KVNamespace } from "@cloudflare/workers-types";
import type { KeyValueStoreArgs } from "../../Storage/KeyValueStore.ts";

/**
 * Options for {@link KeyValueAdapterWorkersKV}.
 * @category configuration
 */
export interface KeyValueAdapterWorkersKVOptions {
  /** Prepended to every key, so several stores can share one namespace. `listKeys` returns only this prefix. */
  readonly prefix?: string;
}

/** The smallest `expirationTtl` Workers KV accepts, in seconds. */
const minimumTtl = 60;

/**
 * Create the adapter. `listKeys` follows KV's cursor until the listing is complete, so it reads
 * the whole prefix; KV lists may lag recent writes like reads do.
 *
 * @category construction
 */
export function KeyValueAdapterWorkersKV(
  namespace: KVNamespace,
  options: KeyValueAdapterWorkersKVOptions = {},
): KeyValueStoreArgs {
  const prefix = options.prefix ?? "";
  return {
    get: key => namespace.get(prefix + key, "text"),
    set: async (key, value, ttl) => {
      if (ttl !== undefined && ttl < minimumTtl) {
        throw new RangeError(`Workers KV needs a ttl of at least ${minimumTtl} seconds, got ${ttl}`);
      }
      await namespace.put(prefix + key, value, ttl === undefined ? undefined : { expirationTtl: ttl });
    },
    delete: key => namespace.delete(prefix + key),
    listKeys: async () => {
      const keys: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await namespace.list({ prefix, ...(cursor === undefined ? {} : { cursor }) });
        for (const { name } of page.keys) keys.push(name.slice(prefix.length));
        cursor = page.list_complete ? undefined : page.cursor;
      } while (cursor !== undefined);
      return keys;
    },
  };
}
