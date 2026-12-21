/**
 * The Geolocation API (`navigator.geolocation`) with failures as values.
 *
 * Browsers expose it only in secure contexts and ask the user before the first fix. Without a
 * `timeout` option the browser may wait forever, so pass one for anything user-facing.
 *
 * @example
 * ```ts
 * import { Geolocation } from "@d4ario0/stdx/Runtime/Browser";
 *
 * const here = await Geolocation.current({ timeout: 10_000 });
 * if (here.ok) console.log(here.value.coords.latitude, here.value.coords.longitude);
 *
 * const position = Geolocation.watch({ enableHighAccuracy: true }); // Svelte: {$position}
 * const stop = position.subscribe(r => r?.ok && console.log(r.value.coords)); // starts watchPosition
 * stop(); // last subscriber gone: clearWatch
 * ```
 * @module
 */
import { Result } from "../../Result.ts";
import { TaggedError } from "../../Data/TaggedErrors.ts";
import * as Ref from "../../Ref.ts";

/**
 * `navigator.geolocation` is missing: an insecure context, a non-browser runtime or an old browser.
 * @category errors
 */
export class Unsupported extends /* @__PURE__ */ TaggedError("Geolocation.Unsupported")<{ message: string }> {}

/**
 * The user or a permissions policy refused location access.
 * @category errors
 */
export class PermissionDenied extends /* @__PURE__ */ TaggedError("Geolocation.PermissionDenied")<{
  message: string;
}> {}

/**
 * The device could not determine a position.
 * @category errors
 */
export class PositionUnavailable extends /* @__PURE__ */ TaggedError("Geolocation.PositionUnavailable")<{
  message: string;
}> {}

/**
 * No position arrived within the `timeout` option.
 * @category errors
 */
export class Timeout extends /* @__PURE__ */ TaggedError("Geolocation.Timeout")<{ message: string }> {}

/** @category errors */
export type GeolocationError = Unsupported | PermissionDenied | PositionUnavailable | Timeout;

const geolocation = () => (globalThis as { navigator?: Navigator }).navigator?.geolocation;

const unsupported = (op: string) =>
  new Unsupported({ message: `${op}: navigator.geolocation is unavailable (needs a secure context)` });

/** `GeolocationPositionError` codes are 1, 2 and 3; the class is not a global outside browsers. */
const failure = (op: string, error: GeolocationPositionError) => {
  const message = `${op}: ${error.message}`;
  if (error.code === 1) return new PermissionDenied({ message });
  if (error.code === 3) return new Timeout({ message });
  return new PositionUnavailable({ message });
};

/**
 * Get one position fix.
 * @category operations
 */
export const current = Result.fn("Geolocation.current")(async function* (options?: PositionOptions) {
  const api = geolocation();
  if (!api) return yield* unsupported(this.name);
  const name = this.name;
  return yield* await new Promise<Result<GeolocationPosition, GeolocationError>>(resolve =>
    api.getCurrentPosition(
      position => resolve(Result.ok(position)),
      error => resolve(Result.error(failure(name, error))),
      options,
    ));
});

/**
 * Watch the position as a ref: `undefined` until the first fix, then the latest fix or error.
 * `watchPosition` runs only while the ref has subscribers; the last unsubscribe clears it, so
 * Svelte's `$position` and React's `useSyncExternalStore(ref.subscribe, ref.get)` clean up on
 * unmount. Errors update the ref without ending the watch.
 * @category operations
 */
export function watch(
  options?: PositionOptions,
): Ref.ReadonlyRef<Result<GeolocationPosition, GeolocationError> | undefined> {
  const op = "Geolocation.watch";
  return Ref.readable<Result<GeolocationPosition, GeolocationError> | undefined>(undefined, set => {
    const api = geolocation();
    if (!api) {
      set(Result.error(unsupported(op)));
      return () => {};
    }
    const id = api.watchPosition(
      position => set(Result.ok(position)),
      error => set(Result.error(failure(op, error))),
      options,
    );
    return () => api.clearWatch(id);
  }, { equals: Object.is }); // every fix is a new object, so identity is the change check
}
