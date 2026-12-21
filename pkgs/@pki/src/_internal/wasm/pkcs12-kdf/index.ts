/**
 * The RFC 7292 key derivation in WebAssembly (pkgs/_wasm-helpers/pkcs12): 2.7x faster than the
 * TypeScript loop with SHA-1, 1.5x with SHA-256. Neither Web Crypto nor `node:crypto` implements it.
 *
 * The module is about 3 KB, under the 4 KB browsers compile synchronously on the main thread, so
 * it loads on first use and the derivation stays synchronous. Where compiling from bytes is not
 * allowed (Cloudflare Workers), {@link derive} returns `undefined` and the caller uses TypeScript.
 * @internal
 */
import * as Base64 from "@d4ario0/stdx/Encoding/Base64";
import { Result } from "@d4ario0/stdx/Result";
import { base64 } from "./module.ts";

interface Exports {
  readonly memory: WebAssembly.Memory;
  input(): number;
  output(): number;
  kdf(hash: number, passwordLength: number, saltLength: number, id: number, iterations: number, length: number): number;
  clear(): void;
}

let instance: Exports | null | undefined;

/** The module's exports, compiled once; `null` where the runtime refuses to compile it. */
function load(): Exports | null {
  if (instance === undefined) {
    instance = Base64.decode(base64)
      .flatMap(bytes => Result.try(() => new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports as unknown as Exports))
      .getOrNull();
  }
  return instance;
}

/**
 * Derive `length` bytes, or `undefined` where the module is unavailable. `password` is the
 * UTF-16BE password with its NUL terminator (empty for a null password). Arguments are already
 * validated by the caller against the same limits the module enforces. Every buffer in the module
 * is zeroed before returning.
 */
export function derive(
  hash: "SHA-1" | "SHA-256", password: Uint8Array, salt: Uint8Array, id: 1 | 2 | 3, iterations: number, length: number,
): Uint8Array | undefined {
  const wasm = load();
  if (!wasm) return undefined;
  try {
    const memory = new Uint8Array(wasm.memory.buffer);
    const input = wasm.input();
    memory.set(password, input);
    memory.set(salt, input + password.length);
    const written = wasm.kdf(hash === "SHA-1" ? 1 : 2, password.length, salt.length, id, iterations, length);
    return written === length ? new Uint8Array(wasm.memory.buffer, wasm.output(), length).slice() : undefined;
  } finally {
    wasm.clear();
  }
}

/** Whether the module compiled in this runtime. For tests. */
export const available = (): boolean => load() !== null;
