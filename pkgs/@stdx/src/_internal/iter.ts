import { guard } from "./guard.ts";
import type { Result } from "../Result.ts";

// Keep callback diagnostics specific to the public entry point.

export function* filterMap<T, U, E>(
  operation: string,
  v: Iterable<T>,
  f: (item: T, index: number) => Result<U, E>,
): Generator<U, void, undefined> {
  let i = 0;
  for (const item of v) {
    const result = guard(operation, () => f(item, i++));
    if (result.ok) yield result.value;
  }
}

export function* uniqueBy<T, K>(
  operation: string,
  v: Iterable<T>, key: (item: T, index: number) => K,
): Generator<T> {
  const seen = new Set<K>();
  let i = 0;
  for (const item of v) {
    const k = guard(operation, () => key(item, i++));
    if (seen.has(k)) continue;
    seen.add(k);
    yield item;
  }
}

export function* zipWith<T, U, R>(
  operation: string,
  v: Iterable<T>, other: Iterable<U>, f: (a: T, b: U, index: number) => R,
): Generator<R> {
  const right = other[Symbol.iterator]();
  let done = false;
  let i = 0;
  try {
    for (const a of v) {
      const b = right.next();
      if (b.done) {
        done = true;
        return;
      }
      yield guard(operation, () => f(a, b.value, i++));
    }
  } finally {
    if (!done) right.return?.();
  }
}
