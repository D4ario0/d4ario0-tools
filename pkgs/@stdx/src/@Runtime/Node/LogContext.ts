/**
 * Log fields scoped to a call and everything it awaits, such as a request id, on
 * `AsyncLocalStorage`. Connect it once with `Logger.configure({ context: NodeLogContext.current })`,
 * then wrap each unit of work in {@link run}.
 *
 * Cloudflare Workers provide `node:async_hooks` with `nodejs_compat` (on by default from
 * compatibility date 2026-08-04) or `nodejs_als`.
 *
 * @example
 * ```ts
 * import { Logger } from "@d4ario0/stdx";
 * import { NodeLogContext } from "@d4ario0/stdx/Runtime/Node";
 *
 * Logger.configure({ format: "json", context: NodeLogContext.current });
 * await NodeLogContext.run({ requestId: "r1" }, async () => {
 *   Logger.info("Loaded"); // {"timestamp":"…","level":"INFO","message":"Loaded","requestId":"r1"}
 * });
 * ```
 * @module
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { Fields } from "../../Logging/LogRecord.ts";

const storage = new AsyncLocalStorage<Fields>();

/**
 * Call `fn` with `fields` added to every message logged inside it, including after `await`.
 * A nested call adds to the outer fields; on a clash the inner value wins.
 *
 * @returns What `fn` returns.
 * @category context
 */
export function run<T>(fields: Fields, fn: () => T): T {
  return storage.run(Object.freeze({ ...storage.getStore(), ...fields }), fn);
}

/**
 * The fields in effect here, or `undefined` outside {@link run}. Pass it as `Logger.configure`'s `context`.
 *
 * @category context
 */
export function current(): Fields | undefined {
  return storage.getStore();
}
