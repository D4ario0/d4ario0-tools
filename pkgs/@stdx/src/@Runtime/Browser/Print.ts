/**
 * Open the print dialog for the page or a single element, and observe print events.
 *
 * `printElement` keeps the page's own styles: a temporary `@media print` rule hides everything
 * except the element, which is pinned to the top left of the first page. The rule and marker are
 * removed on `afterprint`. Fixed or sticky ancestors and `overflow: hidden` containers can still
 * clip the element; give it print-specific CSS if that happens.
 *
 * @example
 * ```ts
 * import { Print } from "@d4ario0/stdx/Runtime/Browser";
 *
 * function printOnClick(button: HTMLButtonElement, invoice: Element) {
 *   button.onclick = () => Print.printElement(invoice);
 * }
 * let expanded = false;
 * Print.printing().subscribe(p => (expanded = p)); // Svelte: const printing = Print.printing(); {$printing}
 * ```
 * @module
 */
import { Result } from "../../Result.ts";
import { Panic, TaggedError } from "../../Data/TaggedErrors.ts";
import * as Ref from "../../Ref.ts";
import * as Thunk from "../../Thunk.ts";

/**
 * `window.print` or `document` is missing: a worker, a non-browser runtime or a restricted webview.
 * @category errors
 */
export class Unsupported extends /* @__PURE__ */ TaggedError("Print.Unsupported")<{ message: string }> {}

type Host = Partial<Pick<Window, "print" | "addEventListener" | "document">>;

const host = () => globalThis as Host;

/**
 * Open the print dialog for the whole page. Chromium and Firefox block until it closes; Safari
 * returns at once. Use {@link printing} to react to the dialog closing.
 * @category operations
 */
export const print = Result.fn("Print.print")(function* () {
  const g = host();
  if (typeof g.print !== "function") return yield* new Unsupported({ message: `${this.name}: window.print is unavailable` });
  g.print();
});

const marker = "data-d4ario0-print";
const css = `@media print {
  body * { visibility: hidden !important; }
  [${marker}], [${marker}] * { visibility: visible !important; }
  [${marker}] { position: absolute !important; top: 0 !important; left: 0 !important; width: 100% !important; margin: 0 !important; }
}`;

/**
 * Open the print dialog showing only `element`.
 * @throws `Panic` when `element` is not attached to the document.
 * @category operations
 */
export const printElement = Result.fn("Print.printElement")(function* (element: Element) {
  const g = host();
  const { document } = g;
  if (typeof g.print !== "function" || !document || typeof g.addEventListener !== "function") {
    return yield* new Unsupported({ message: `${this.name}: window.print or document is unavailable` });
  }
  if (!element.isConnected) throw new Panic(`${this.name}: element is not attached to the document`, undefined);

  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  element.setAttribute(marker, "");
  g.addEventListener("afterprint", () => {
    style.remove();
    element.removeAttribute(marker);
  }, { once: true });
  print();
});

/**
 * Whether a print is in progress: `true` from `beforeprint` to `afterprint`, whichever way the
 * print started (`print`, Ctrl+P, the browser menu). The listeners are attached on the first call
 * and stay for the page's lifetime. Without a window the ref stays `false`.
 * @category operations
 */
export const printing: Thunk.Thunk<Ref.ReadonlyRef<boolean>> = /* @__PURE__ */ Thunk.make("Print.printing", () => {
  const ref = Ref.make(false);
  const g = host();
  if (typeof g.addEventListener === "function") {
    g.addEventListener("beforeprint", () => ref.set(true));
    g.addEventListener("afterprint", () => ref.set(false));
  }
  return { get: ref.get, subscribe: ref.subscribe };
});
