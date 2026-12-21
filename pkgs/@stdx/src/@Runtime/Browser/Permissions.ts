/**
 * The Permissions API (`navigator.permissions`) with failures as values. Read whether a feature is
 * `granted`, `denied` or still at `prompt` without triggering the prompt, once with {@link query}
 * or live with {@link watch}.
 *
 * Supported names differ per browser. A name the browser does not know rejects with a `TypeError`
 * and becomes {@link UnsupportedPermission}; `clipboard-read` and `clipboard-write`, for example,
 * are Chromium-only.
 *
 * @example
 * ```ts
 * import { Geolocation, Permissions } from "@d4ario0/stdx/Runtime/Browser";
 *
 * const geo = Permissions.watch("geolocation"); // Svelte: {#if $geo?.ok && $geo.value === "prompt"}
 * const stop = geo.subscribe(r => {
 *   if (r?.ok && r.value === "granted") void Geolocation.current({ timeout: 10_000 });
 * });
 * ```
 * @module
 */
import { Result } from "../../Result.ts";
import { TaggedError, isError } from "../../Data/TaggedErrors.ts";
import * as Ref from "../../Ref.ts";

/**
 * A permission name. The DOM library's `PermissionName` plus the Chromium clipboard names.
 * @category types
 */
export type Name = PermissionName | "clipboard-read" | "clipboard-write";

/**
 * A name, or a descriptor for permissions that take options: `{ name: "push", userVisibleOnly: true }`
 * or `{ name: "midi", sysex: true }`.
 * @category types
 */
export type Descriptor = Name | { readonly name: Name; readonly userVisibleOnly?: boolean; readonly sysex?: boolean };

/**
 * `navigator.permissions` is missing: a non-browser runtime or an old browser.
 * @category errors
 */
export class Unsupported extends /* @__PURE__ */ TaggedError("Permissions.Unsupported")<{ message: string }> {}

/**
 * This browser does not know the permission name (the query rejected with a `TypeError`).
 * @category errors
 */
export class UnsupportedPermission extends /* @__PURE__ */ TaggedError("Permissions.UnsupportedPermission")<{
  permission: Name;
  message: string;
  cause: unknown;
}> {}

/**
 * Any other rejection, such as `InvalidStateError` from a detached document.
 * @category errors
 */
export class Failed extends /* @__PURE__ */ TaggedError("Permissions.Failed")<{ message: string; cause: unknown }> {}

/** @category errors */
export type PermissionsError = Unsupported | UnsupportedPermission | Failed;

const permissions = () => (globalThis as { navigator?: Navigator }).navigator?.permissions;

const status = Result.fn("Permissions.query")(async function* (descriptor: Descriptor) {
  const api = permissions();
  if (!api) return yield* new Unsupported({ message: `${this.name}: navigator.permissions is unavailable` });
  const normalized = typeof descriptor === "string" ? { name: descriptor } : descriptor;
  const op = this.name;
  // The DOM typings only list the standard names; browsers validate the rest at runtime.
  return yield* Result.try(() => api.query(normalized as PermissionDescriptor), cause => {
    const message = `${op}: ${isError(cause) ? cause.message : String(cause)}`;
    return cause instanceof TypeError
      ? new UnsupportedPermission({ permission: normalized.name, message, cause })
      : new Failed({ message, cause });
  });
});

/**
 * Read the current state once. Never shows a prompt.
 * @category operations
 */
export const query = Result.fn("Permissions.query")(async function* (descriptor: Descriptor) {
  return (yield* status(descriptor)).state;
});

/**
 * Track the state as a ref: `undefined` until the first query settles, then the state or the
 * query's error. The query and the `change` listener run only while the ref has subscribers.
 * @category operations
 */
export function watch(descriptor: Descriptor): Ref.ReadonlyRef<Result<PermissionState, PermissionsError> | undefined> {
  return Ref.readable<Result<PermissionState, PermissionsError> | undefined>(undefined, set => {
    let active = true;
    let current: PermissionStatus | undefined;
    const onChange = () => { if (current) set(Result.ok(current.state)); };
    void status(descriptor).then(result => {
      if (!active) return;
      if (!result.ok) return set(Result.error(result.error));
      current = result.value;
      current.addEventListener("change", onChange);
      onChange();
    });
    return () => {
      active = false;
      current?.removeEventListener("change", onChange);
    };
  }, { equals: Object.is });
}
