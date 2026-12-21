/**
 * The async Clipboard API (`navigator.clipboard`) with failures as values.
 *
 * Browsers expose it only in secure contexts (HTTPS or localhost). Reads usually need a permission
 * prompt, and most browsers only allow writes during a user gesture while the document has focus.
 * Both rejections arrive as `NotAllowedError` and become {@link PermissionDenied}.
 *
 * @example
 * ```ts
 * import { Clipboard } from "@d4ario0/stdx/Runtime/Browser";
 *
 * function copyOnClick(button: HTMLButtonElement) {
 *   button.onclick = async () => {
 *     const copied = await Clipboard.writeText("npm i @d4ario0/stdx");
 *     if (!copied.ok) console.warn(copied.error.message);
 *   };
 * }
 * ```
 * @module
 */
import { Result } from "../../Result.ts";
import { TaggedError, isError } from "../../Data/TaggedErrors.ts";

/**
 * `navigator.clipboard` is missing: an insecure context, a non-browser runtime or an old browser.
 * @category errors
 */
export class Unsupported extends /* @__PURE__ */ TaggedError("Clipboard.Unsupported")<{ message: string }> {}

/**
 * The browser refused access: permission denied, no user gesture, or the document lacks focus.
 * @category errors
 */
export class PermissionDenied extends /* @__PURE__ */ TaggedError("Clipboard.PermissionDenied")<{
  message: string;
  cause: unknown;
}> {}

/**
 * Any other rejection, such as a `DataError` for an item the browser cannot encode.
 * @category errors
 */
export class Failed extends /* @__PURE__ */ TaggedError("Clipboard.Failed")<{ message: string; cause: unknown }> {}

/** @category errors */
export type ClipboardError = Unsupported | PermissionDenied | Failed;

const clipboard = () => (globalThis as { navigator?: Navigator }).navigator?.clipboard;

const unsupported = (op: string) =>
  new Unsupported({ message: `${op}: navigator.clipboard is unavailable (needs a secure context)` });

const failure = (op: string) => (cause: unknown) => {
  const message = `${op}: ${isError(cause) ? cause.message : String(cause)}`;
  return isError(cause) && cause.name === "NotAllowedError"
    ? new PermissionDenied({ message, cause })
    : new Failed({ message, cause });
};

/**
 * Read the clipboard as plain text.
 * @category operations
 */
export const readText = Result.fn("Clipboard.readText")(async function* () {
  const api = clipboard();
  if (!api) return yield* unsupported(this.name);
  return yield* Result.try(() => api.readText(), failure(this.name));
});

/**
 * Replace the clipboard with plain text.
 * @category operations
 */
export const writeText = Result.fn("Clipboard.writeText")(async function* (text: string) {
  const api = clipboard();
  if (!api) return yield* unsupported(this.name);
  return yield* Result.try(() => api.writeText(text), failure(this.name));
});

/**
 * Read every clipboard item, each with its MIME types. Get the data with `item.getType(type)`.
 * @category operations
 */
export const read = Result.fn("Clipboard.read")(async function* () {
  const api = clipboard();
  if (!api) return yield* unsupported(this.name);
  return yield* Result.try(() => api.read(), failure(this.name));
});

/**
 * Replace the clipboard with rich items, for example
 * `new ClipboardItem({ "image/png": blob, "text/plain": alt })`.
 * Browsers guarantee only `text/plain`, `text/html` and `image/png`.
 * @category operations
 */
export const write = Result.fn("Clipboard.write")(async function* (items: readonly ClipboardItem[]) {
  const api = clipboard();
  if (!api) return yield* unsupported(this.name);
  return yield* Result.try(() => api.write([...items]), failure(this.name));
});
