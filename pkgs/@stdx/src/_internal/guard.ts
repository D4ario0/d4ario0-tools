import { Panic } from "./panic.ts";

/** Preserve existing panics and wrap other callback failures with their cause. */
export function guard<T>(operation: string, fn: () => T): T {
  try {
    return fn();
  } catch (cause) {
    if (Panic.is(cause)) throw cause;
    throw new Panic(`${operation} threw`, cause);
  }
}

/** Wrap synchronous throws and rejected callbacks in the same panic boundary. */
export async function guardAsync<T>(operation: string, fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (cause) {
    if (Panic.is(cause)) throw cause;
    throw new Panic(`${operation} threw`, cause);
  }
}
