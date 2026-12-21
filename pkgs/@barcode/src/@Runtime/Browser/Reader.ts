/**
 * A camera code reader without UI: it opens the camera into your `<video>`, scans it, and exposes
 * its state as `Ref`s. You render the layout, center zone and buttons; this holds the logic.
 *
 * It composes {@link Camera} (stream), `Scanner.detector` (native or bundled decoder), the scan
 * region, a scan-rate limit, a duplicate window, the torch, and pausing while the page is hidden.
 *
 * @example
 * ```ts
 * import { Reader } from "@d4ario0/barcode/Runtime/Browser";
 *
 * const reader = Reader.create(video, { formats: ["qr_code"], region: "center", maxScansPerSecond: 8 });
 * reader.result.subscribe(scan => scan && open(scan.value));
 * reader.status.subscribe(status => (spinner.hidden = status !== "starting"));
 * await reader.start();
 * // later
 * reader.dispose();
 * ```
 * @module
 */
import { Result, AsyncResult } from "@d4ario0/stdx/Result";
import { TaggedError, isError } from "@d4ario0/stdx/Data/TaggedErrors";
import * as Ref from "@d4ario0/stdx/Ref";
import { Camera } from "@d4ario0/stdx/Runtime/Browser";
import * as Scanner from "./Scanner.ts";

/**
 * Where the reader is. `paused` means the page is hidden and the camera is released until it
 * is visible again.
 * @category types
 */
export type Status = "idle" | "starting" | "running" | "paused" | "error";

/**
 * Why the reader is in the `error` state.
 * @category errors
 */
export type ReaderError = Camera.CameraError | Scanner.Unsupported | Scanner.Failed;

/**
 * Toggling the torch failed, or this camera has none.
 * @category errors
 */
export class FlashFailed extends /* @__PURE__ */ TaggedError("Reader.FlashFailed")<{ message: string; cause: unknown }> {}

/**
 * A code that passed the duplicate window. `at` is `Date.now()` when it was accepted, so reading
 * the same ticket twice is two different values.
 * @category types
 */
export interface Scan extends Scanner.Detected {
  readonly at: number;
}

/**
 * The torch of the running camera.
 * @category types
 */
export interface Flash {
  /** The camera reports torch support. Only known while running. */
  readonly available: boolean;
  readonly on: boolean;
}

/**
 * Options for {@link create}.
 * @category configuration
 */
export interface ReaderOptions extends Scanner.QrDetectorOptions {
  /** Formats to read. Defaults to `["qr_code"]`. Linear barcodes need the native detector. */
  readonly formats?: readonly Scanner.Format[];
  /** A detector to use instead of `Scanner.detector(formats)`, for example one in a Web Worker. */
  readonly detector?: Scanner.Detector;
  readonly facing?: "environment" | "user";
  readonly deviceId?: string;
  /** Limit detections per second. Defaults to no limit. */
  readonly maxScansPerSecond?: number;
  /** The same value inside this window is reported once. Defaults to 1500 ms; 0 reports every read. */
  readonly duplicateWindowMs?: number;
  /** Release the camera while the page is hidden and reopen it after. Defaults to `true`. */
  readonly pauseWhenHidden?: boolean;
  /** Check the native detector against a generated QR code before trusting it. See `Scanner.nativeDetector`. */
  readonly verifyNative?: boolean;
}

/**
 * A running reader. Every field is stable for the reader's lifetime.
 * @category types
 */
export interface Reader {
  readonly status: Ref.ReadonlyRef<Status>;
  /** The reason for the last `error` status; cleared when a start begins. */
  readonly error: Ref.ReadonlyRef<ReaderError | undefined>;
  /** The latest accepted code, `undefined` until the first one. */
  readonly result: Ref.ReadonlyRef<Scan | undefined>;
  readonly flash: Ref.ReadonlyRef<Flash>;
  /** Open the camera and start scanning. Resolves when it runs or fails; also sets `status`. */
  start(): AsyncResult<void, ReaderError>;
  /** Release the camera. Safe at any time, including while starting. */
  stop(): void;
  /** Resolves with the new torch state. Turning it off may restart the camera on some devices. */
  toggleFlash(): AsyncResult<boolean, FlashFailed>;
  /** Stop and remove listeners. The reader cannot be used afterwards. */
  dispose(): void;
}

type TorchTrack = MediaStreamTrack & {
  getCapabilities?(): Record<string, unknown>;
};

/** Pure duplicate-window rule, exported for tests. */
export const isDuplicate = (last: Scan | undefined, next: Scanner.Detected, now: number, windowMs: number): boolean =>
  last !== undefined && last.value === next.value && last.format === next.format && now - last.at < windowMs;

/**
 * Create a reader on a `<video>`. Nothing opens until {@link Reader.start}.
 * @category construction
 */
export function create(video: HTMLVideoElement, options: ReaderOptions = {}): Reader {
  const formats = options.formats ?? ["qr_code"];
  const windowMs = options.duplicateWindowMs ?? 1500;
  const status = Ref.make<Status>("idle");
  const error = Ref.make<ReaderError | undefined>(undefined);
  const result = Ref.make<Scan | undefined>(undefined, { equals: (a, b) => a === b });
  const flash = Ref.make<Flash>({ available: false, on: false });

  let wanted = false; // the user wants the camera running
  let wantFlash = false; // restored after a restart
  let generation = 0; // invalidates a start that was stopped meanwhile
  let running: Camera.Running | undefined;
  let unwatch: (() => void) | undefined;
  let detector: Promise<Result<Scanner.Detector, Scanner.Unsupported>> | undefined;
  let starting: Promise<Result<void, ReaderError>> | undefined;
  let disposed = false;

  const track = () => running?.stream.getVideoTracks()[0] as TorchTrack | undefined;

  const getDetector = () =>
    (detector ??= options.detector
      ? Promise.resolve(Result.ok(options.detector))
      : Scanner.detector(formats, {
          region: options.region,
          maxSide: options.maxSide,
          verify: options.verifyNative,
        }));

  const release = () => {
    unwatch?.();
    unwatch = undefined;
    running?.stop();
    running = undefined;
    flash.set({ available: false, on: false });
  };

  const fail = (cause: ReaderError): Result<never, ReaderError> => {
    release();
    wanted = false;
    error.set(cause);
    status.set("error");
    return Result.error(cause);
  };

  const accept = (found: Result<Scanner.Detected, Scanner.Failed> | undefined) => {
    if (!found) return;
    if (!found.ok) {
      fail(found.error);
      return;
    }
    const now = Date.now();
    if (isDuplicate(result.get(), found.value, now, windowMs)) return;
    result.set({ ...found.value, at: now });
  };

  const open = async (): Promise<Result<void, ReaderError>> => {
    const mine = ++generation;
    error.set(undefined);
    status.set("starting");
    const camera = await Camera.start(video, {
      facing: options.facing,
      deviceId: options.deviceId,
    });
    if (!camera.ok) return mine === generation ? fail(camera.error) : Result.ok();
    if (mine !== generation || !wanted) {
      camera.value.stop();
      return Result.ok();
    }
    const found = await getDetector();
    if (!found.ok) {
      camera.value.stop();
      return mine === generation ? fail(found.error) : Result.ok();
    }
    if (mine !== generation || !wanted) {
      camera.value.stop();
      return Result.ok();
    }
    running = camera.value;
    unwatch = Scanner.watch(video, found.value, {
      maxScansPerSecond: options.maxScansPerSecond,
      distinct: false,
    }).subscribe(accept);
    const t = track();
    const available = t !== undefined && ("torch" in (t.getCapabilities?.() ?? {}) || "torch" in t.getSettings());
    flash.set({ available, on: false });
    status.set("running");
    if (wantFlash && available) await setTorch(true);
    return Result.ok();
  };

  /** Apply the torch constraint; reports the state the track ends in. */
  const setTorch = async (on: boolean): Promise<Result<boolean, FlashFailed>> => {
    const t = track();
    if (!t || !flash.get().available) {
      return Result.error(new FlashFailed({ message: "Reader.toggleFlash: this camera has no torch", cause: undefined }));
    }
    const applied = await Result.try(
      () => t.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] }),
      cause => new FlashFailed({ message: `Reader.toggleFlash: ${isError(cause) ? cause.message : String(cause)}`, cause }),
    );
    if (!applied.ok) return applied;
    // Some browsers keep the torch lit after `torch: false`; closing the stream is the only off switch.
    if (!on && (t.getSettings() as { torch?: boolean }).torch === true) {
      wantFlash = false;
      release();
      const reopened = await open();
      return reopened.ok
        ? Result.ok(false)
        : Result.error(new FlashFailed({ message: "Reader.toggleFlash: could not reopen the camera", cause: reopened.error }));
    }
    flash.set({ available: true, on });
    return Result.ok(on);
  };

  const startOnce = async (): Promise<Result<void, ReaderError>> => {
    if (disposed) return Result.ok();
    wanted = true;
    if (status.get() === "running") return Result.ok();
    starting ??= open().finally(() => {
      starting = undefined;
    });
    return starting;
  };
  const start = (): AsyncResult<void, ReaderError> => Result.fromAsync(startOnce());

  const stop = () => {
    wanted = false;
    generation++;
    release();
    if (status.get() !== "error") status.set("idle");
  };

  const document = (globalThis as { document?: Document }).document;
  const onVisibility = () => {
    if (disposed || options.pauseWhenHidden === false) return;
    if (document!.hidden) {
      if (status.get() !== "running" && status.get() !== "starting") return;
      generation++;
      release();
      status.set("paused");
    } else if (status.get() === "paused" && wanted) {
      void start();
    }
  };
  document?.addEventListener("visibilitychange", onVisibility);

  return {
    status,
    error,
    result,
    flash,
    start,
    stop,
    toggleFlash: () =>
      Result.fromAsync(
        (async () => {
          const next = !flash.get().on;
          if (!next) wantFlash = false;
          const done = await setTorch(next);
          if (done.ok) wantFlash = done.value;
          return done;
        })(),
      ),
    dispose: () => {
      stop();
      disposed = true;
      document?.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
