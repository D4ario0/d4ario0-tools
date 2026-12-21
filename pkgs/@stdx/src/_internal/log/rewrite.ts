import { isRedactable, resolve } from "../../Logging/Redactable.ts";
import { isError } from "../errors.ts";

export interface RewriteOptions {
  /** Replace redactable values by what their method returns. */
  readonly redactables?: boolean;
  /** Replace the value stored under a key for which this returns a replacement. */
  readonly key?: (key: string) => boolean;
  /** What a matching key's value becomes. */
  readonly placeholder?: string;
}

const skipped = (value: object) => value instanceof Date || value instanceof Map || value instanceof Set || ArrayBuffer.isView(value);

/**
 * Walk objects and arrays and replace redactable values and the values of matching keys. A
 * container that has nothing to replace is returned as the same reference. The others are
 * copied with the same prototype and property descriptors; an error stays a real `Error`. An
 * error's `cause` is walked too. Accessors are not invoked, and cycles are left as they are.
 */
export function rewrite(value: unknown, options: RewriteOptions, path = new WeakSet<object>(), depth = 0): unknown {
  if (options.redactables && isRedactable(value)) {
    const next = resolve(value);
    return next !== null && typeof next === "object" && !isRedactable(next) ? rewrite(next, options, path, depth + 1) : next;
  }
  if (value === null || typeof value !== "object" || path.has(value) || depth >= 32 || skipped(value)) return value;
  path.add(value);
  try {
    const keys = Object.keys(value);
    if (isError(value) && Object.hasOwn(value, "cause") && !keys.includes("cause")) keys.push("cause");
    let changes: Map<string, unknown> | undefined;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor)) continue;
      const next = options.key?.(key) ? options.placeholder ?? "[Redacted]" : rewrite(descriptor.value, options, path, depth + 1);
      if (next !== descriptor.value) (changes ??= new Map()).set(key, next);
    }
    return changes ? copy(value, changes) : value;
  } finally {
    path.delete(value);
  }
}

function copy(value: object, changes: Map<string, unknown>): object {
  if (Array.isArray(value)) {
    const array = value.slice();
    for (const [key, next] of changes) array[Number(key)] = next;
    return array;
  }
  // Descriptors, not Object.assign: keeps non-enumerable `message`, `stack` and `cause`, keeps
  // readonly payload fields readonly, and never runs a getter.
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const [key, next] of changes) descriptors[key] = { ...descriptors[key], value: next };
  if (!isError(value)) return Object.create(Object.getPrototypeOf(value), descriptors);
  // A new Error has the internal error slot, so the copy still passes `isError`. V8's `stack` is
  // an accessor that reads the receiver, so pin the original stack as data.
  descriptors.stack = { value: value.stack, writable: true, enumerable: false, configurable: true };
  return Object.defineProperties(Object.setPrototypeOf(new Error(), Object.getPrototypeOf(value)), descriptors);
}
