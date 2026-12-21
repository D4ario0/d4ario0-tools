/**
 * Read QR codes and barcodes from a playing `<video>`, usually one started with `Camera.start`
 * from `@d4ario0/stdx/Runtime/Browser`. `Reader` builds on this module and
 * adds the camera, the torch, a duplicate window and pausing while the page is hidden; use it unless
 * you need the parts separately.
 *
 * Detection goes through a {@link Detector}. {@link detector} picks the native `BarcodeDetector`
 * when the browser supports every requested format, and otherwise falls back to the bundled QR
 * decoder (`Qr.decode`, main thread, about 2-5 ms per 720p-1080p frame) when only `qr_code` is
 * requested. Linear barcodes need native support; check {@link supportedFormats}.
 * Pass `region` and `maxSide` to {@link qrDetector} to crop and downscale the frame on the canvas
 * before decoding, and `maxScansPerSecond` to {@link watch} to throttle; both cut main-thread work
 * on phones. A custom `Detector`, such as one that decodes in a Web Worker, plugs into
 * {@link watch} and {@link scan} the same way.
 *
 * @example
 * ```ts
 * import { Camera } from "@d4ario0/stdx/Runtime/Browser";
 * import { Scanner } from "@d4ario0/barcode/Runtime/Browser";
 *
 * const camera = await Camera.start(video);
 * const detector = await Scanner.detector(["qr_code"]);
 * if (camera.ok && detector.ok) {
 *   const code = await Scanner.scan(video, detector.value, { signal: AbortSignal.timeout(30_000) });
 *   camera.value.stop();
 * }
 * ```
 * @module
 */
import { Result, AsyncResult } from "@d4ario0/stdx/Result";
import { TaggedError, isError } from "@d4ario0/stdx/Data/TaggedErrors";
import * as Ref from "@d4ario0/stdx/Ref";
import * as Deferred from "@d4ario0/stdx/Async/Deferred";
import * as Qr from "../../Qr.ts";

/**
 * Formats from the `BarcodeDetector` spec. Which ones work depends on the browser.
 * @category types
 */
export type Format =
  | "aztec" | "codabar" | "code_128" | "code_39" | "code_93" | "data_matrix" | "ean_13" | "ean_8"
  | "itf" | "pdf417" | "qr_code" | "upc_a" | "upc_e";

/**
 * A code read from a frame.
 * @category types
 */
export interface Detected {
  readonly format: Format;
  readonly value: string;
}

/**
 * Finds codes in the current frame of a video. Resolves with an empty array on a miss; a
 * rejection is reported as {@link Failed}.
 * @category types
 */
export interface Detector {
  readonly formats: readonly Format[];
  detect(video: HTMLVideoElement): Promise<readonly Detected[]>;
}

/**
 * No detector can read the requested formats in this browser.
 * @category errors
 */
export class Unsupported extends /* @__PURE__ */ TaggedError("Scanner.Unsupported")<{
  formats: readonly Format[];
  message: string;
}> {}

/**
 * The detector rejected. Scanning stops; start it again with a new subscription.
 * @category errors
 */
export class Failed extends /* @__PURE__ */ TaggedError("Scanner.Failed")<{ message: string; cause: unknown }> {}

/**
 * The `signal` passed to {@link scan} aborted before a code was read.
 * @category errors
 */
export class Aborted extends /* @__PURE__ */ TaggedError("Scanner.Aborted")<{ reason: unknown }> {}

/** The parts of the `BarcodeDetector` API we use; the DOM library does not declare it. */
interface NativeBarcodeDetector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string; format: string }[]>;
}
interface NativeBarcodeDetectorClass {
  new (options: { formats: string[] }): NativeBarcodeDetector;
  getSupportedFormats(): Promise<string[]>;
}

const nativeClass = () => (globalThis as { BarcodeDetector?: NativeBarcodeDetectorClass }).BarcodeDetector;

const nativeFormats = async (): Promise<readonly string[]> => {
  const native = nativeClass();
  if (!native) return [];
  return Result.try(() => native.getSupportedFormats()).then(r => r.getOrElse(() => []));
};

type Canvas = { width: number; height: number; getContext(id: "2d", o: object): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null };

const makeCanvas = (): Canvas | undefined => {
  const g = globalThis as { OffscreenCanvas?: typeof OffscreenCanvas; document?: Document };
  if (typeof g.OffscreenCanvas === "function") return new g.OffscreenCanvas(1, 1);
  return g.document?.createElement("canvas");
};

/**
 * Part of the frame to decode, as fractions of the video size (0 to 1).
 * @category configuration
 */
export interface Region {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Options for {@link qrDetector}.
 * @category configuration
 */
export interface QrDetectorOptions {
  /**
   * Decode only this part of the frame. `"center"` is a centered square of two thirds of the
   * shorter side, which suits a viewfinder overlay. Defaults to the whole frame.
   */
  readonly region?: Region | "center";
  /** Shrink the decoded area so its longer side is at most this many pixels. Never upscales. */
  readonly maxSide?: number;
}

/** The source rectangle and canvas size for one frame. Pure, so it is testable without a browser. */
export const frameGeometry = (
  videoWidth: number,
  videoHeight: number,
  { region, maxSide }: QrDetectorOptions = {},
) => {
  let sx = 0, sy = 0, sw = videoWidth, sh = videoHeight;
  if (region === "center") {
    sw = sh = Math.round((2 / 3) * Math.min(videoWidth, videoHeight));
    sx = Math.round((videoWidth - sw) / 2);
    sy = Math.round((videoHeight - sh) / 2);
  } else if (region) {
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    sx = Math.round(clamp(region.x) * videoWidth);
    sy = Math.round(clamp(region.y) * videoHeight);
    sw = Math.round(clamp(region.width) * videoWidth);
    sh = Math.round(clamp(region.height) * videoHeight);
    sw = Math.max(1, Math.min(sw, videoWidth - sx));
    sh = Math.max(1, Math.min(sh, videoHeight - sy));
  }
  const scale = maxSide && maxSide > 0 ? Math.min(1, maxSide / Math.max(sw, sh)) : 1;
  return { sx, sy, sw, sh, dw: Math.max(1, Math.round(sw * scale)), dh: Math.max(1, Math.round(sh * scale)) };
};

/**
 * The bundled QR decoder on the main thread. Fails when there is no canvas to read pixels from.
 * @category detectors
 */
export const qrDetector = /* @__PURE__ */ (/* @__PURE__ */ Result.fn("Scanner.qrDetector"))(function* (options: QrDetectorOptions = {}) {
  const canvas = makeCanvas();
  const context = canvas?.getContext("2d", { willReadFrequently: true });
  if (!canvas || !context) {
    return yield* new Unsupported({ formats: ["qr_code"], message: `${this.name}: no 2D canvas in this runtime` });
  }
  const detector: Detector = {
    formats: ["qr_code"],
    async detect(video) {
      const { videoWidth, videoHeight } = video;
      if (videoWidth === 0 || videoHeight === 0) return [];
      const { sx, sy, sw, sh, dw, dh } = frameGeometry(videoWidth, videoHeight, options);
      // Assigning a size clears the canvas, so only do it when it changes.
      if (canvas.width !== dw) canvas.width = dw;
      if (canvas.height !== dh) canvas.height = dh;
      // No smoothing keeps module edges sharp when the frame is scaled down.
      context.imageSmoothingEnabled = false;
      // The browser crops and scales while drawing, so getImageData copies only dw x dh pixels.
      context.drawImage(video, sx, sy, sw, sh, 0, 0, dw, dh);
      const decoded = Qr.decode(context.getImageData(0, 0, dw, dh));
      return decoded.ok ? [{ format: "qr_code", value: decoded.value }] : [];
    },
  };
  return detector;
});

/** Native errors that mean the detector is unusable here, not that a frame had no code. */
const nativeBroken = /not implemented|service unavailable/i;

/**
 * Draw a known QR code and check the native detector reads it. Some browsers report support and
 * never find a code (Chromium on Apple-silicon macOS 13, for example).
 */
const nativeReadsQr = async (instance: NativeBarcodeDetector): Promise<boolean> => {
  const matrix = Qr.encode("scanner").getOrElse(() => undefined);
  const canvas = makeCanvas();
  const context = canvas?.getContext("2d", {});
  if (!matrix || !canvas || !context) return true; // cannot test; trust the browser
  const scale = 4, quiet = 4;
  canvas.width = canvas.height = (matrix.length + 2 * quiet) * scale;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#000";
  matrix.forEach((row, y) => row.forEach((dark, x) => {
    if (dark) context.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
  }));
  const found = await Result.try(() => instance.detect(canvas as CanvasImageSource));
  return !found.ok || found.value.some(code => code.rawValue === "scanner");
};

/**
 * Options for {@link nativeDetector}.
 * @category configuration
 */
export interface NativeDetectorOptions {
  /**
   * When `qr_code` is requested, decode a generated QR code once first and report `Unsupported` if
   * the browser cannot read it. Costs one encode and one detect at startup.
   */
  readonly verify?: boolean;
}

/**
 * The browser's `BarcodeDetector`, when it supports every format in `formats`.
 * @category detectors
 */
export const nativeDetector = /* @__PURE__ */ (/* @__PURE__ */ Result.fn("Scanner.nativeDetector"))(async function* (
  formats: readonly Format[],
  options: NativeDetectorOptions = {},
) {
  const native = nativeClass();
  const supported = await nativeFormats();
  const missing = formats.filter(f => !supported.includes(f));
  if (!native || missing.length > 0) {
    return yield* new Unsupported({ formats: missing, message: `${this.name}: BarcodeDetector cannot read ${missing.join(", ") || "anything here"}` });
  }
  const instance = new native({ formats: [...formats] });
  if (options.verify && formats.includes("qr_code") && !(await nativeReadsQr(instance))) {
    return yield* new Unsupported({ formats: ["qr_code"], message: `${this.name}: BarcodeDetector did not read a test QR code` });
  }
  const detector: Detector = {
    formats,
    async detect(video) {
      const found = await instance.detect(video);
      return found.map(({ format, rawValue }) => ({ format: format as Format, value: rawValue }));
    },
  };
  return detector;
});

/**
 * Options for {@link detector}.
 * @category configuration
 */
export interface DetectorOptions extends NativeDetectorOptions, QrDetectorOptions {}

/**
 * The best available detector: native for any supported formats, the bundled decoder for QR only.
 * If the native detector throws "not implemented" or "service unavailable" while scanning a
 * QR-only detector, it switches to the bundled decoder for the rest of its life.
 * @category detectors
 */
export const detector = /* @__PURE__ */ (/* @__PURE__ */ Result.fn("Scanner.detector"))(async function* (
  formats: readonly Format[] = ["qr_code"],
  options: DetectorOptions = {},
) {
  const qrOnly = formats.length === 1 && formats[0] === "qr_code";
  const native = await nativeDetector(formats, options);
  if (!native.ok) return qrOnly ? yield* qrDetector(options) : yield* native;
  if (!qrOnly) return native.value;
  let fallback: Detector | undefined;
  const resilient: Detector = {
    formats,
    async detect(video) {
      if (fallback) return fallback.detect(video);
      try {
        return await native.value.detect(video);
      } catch (cause) {
        if (!nativeBroken.test(isError(cause) ? cause.message : String(cause))) throw cause;
        const bundled = qrDetector(options);
        if (!bundled.ok) throw cause;
        fallback = bundled.value;
        return fallback.detect(video);
      }
    },
  };
  return resilient;
});

/**
 * Formats {@link detector} can read here: the native ones plus `qr_code` when the bundled
 * decoder can run.
 * @category detectors
 */
export const supportedFormats = async (): Promise<readonly Format[]> => {
  const formats = new Set((await nativeFormats()) as Format[]);
  if (makeCanvas()) formats.add("qr_code");
  return [...formats];
};

/** Run `tick` once per new video frame, falling back to animation frames, then to a 100 ms timer. */
const everyFrame = (video: HTMLVideoElement, tick: () => void): void => {
  if (typeof video.requestVideoFrameCallback === "function") video.requestVideoFrameCallback(() => tick());
  else if (typeof globalThis.requestAnimationFrame === "function") globalThis.requestAnimationFrame(() => tick());
  else setTimeout(tick, 100);
};

const sameResult = (a: Result<Detected, Failed> | undefined, b: Result<Detected, Failed> | undefined) =>
  a === b || (a !== undefined && b !== undefined && a.ok && b.ok && a.value.format === b.value.format && a.value.value === b.value.value);

/**
 * Options for {@link watch}.
 * @category configuration
 */
export interface WatchOptions {
  /** Limit detections per second to save battery. Defaults to one per video frame. */
  readonly maxScansPerSecond?: number;
  /**
   * Notify only when the code differs from the previous one. Defaults to `true`; pass `false` to
   * be told about every read, for example to apply your own duplicate window.
   */
  readonly distinct?: boolean;
}

/**
 * Scan continuously: `undefined` until the first read, then the latest code or a {@link Failed}.
 * Frames are processed only while the ref has subscribers, one at a time, and not while the page
 * is hidden. Holding the same code in view does not notify again; a different code does.
 * @category scanning
 */
export function watch(
  video: HTMLVideoElement,
  detector: Detector,
  options: WatchOptions = {},
): Ref.ReadonlyRef<Result<Detected, Failed> | undefined> {
  const minGap = options.maxScansPerSecond && options.maxScansPerSecond > 0 ? 1000 / options.maxScansPerSecond : 0;
  return Ref.readable<Result<Detected, Failed> | undefined>(undefined, set => {
    let active = true;
    let lastScan = 0;
    let unhide: (() => void) | undefined;
    const tick = async () => {
      if (!active) return;
      const doc = (globalThis as { document?: Document }).document;
      if (doc?.hidden) {
        // Timer-based frame sources keep firing in background tabs; wait until the page is back.
        const resume = () => { unhide = undefined; void tick(); };
        doc.addEventListener("visibilitychange", resume, { once: true });
        unhide = () => doc.removeEventListener("visibilitychange", resume);
        return;
      }
      // HAVE_CURRENT_DATA: a frame is available to read.
      if (video.readyState >= 2) {
        const wait = minGap - (Date.now() - lastScan);
        if (wait > 0) {
          await new Promise(resolve => setTimeout(resolve, wait));
          if (!active) return;
        }
        lastScan = Date.now();
        const found = await Result.try(() => detector.detect(video), cause =>
          new Failed({ message: `Scanner.watch: ${isError(cause) ? cause.message : String(cause)}`, cause }));
        if (!active) return;
        if (!found.ok) return set(Result.error(found.error));
        const first = found.value[0];
        if (first) set(Result.ok(first));
      }
      everyFrame(video, tick);
    };
    void tick();
    return () => { active = false; unhide?.(); };
  }, { equals: options.distinct === false ? () => false : sameResult });
}

/**
 * Resolve with the first code read, then stop scanning.
 * @category scanning
 */
export function scan(
  video: HTMLVideoElement,
  detector: Detector,
  options: WatchOptions & { readonly signal?: AbortSignal } = {},
): AsyncResult<Detected, Failed | Aborted> {
  const { signal } = options;
  if (signal?.aborted) return AsyncResult.error(new Aborted({ reason: signal.reason }));
  const done = Deferred.make<Detected, Failed | Aborted>();
  const onAbort = () => Deferred.fail(done, new Aborted({ reason: signal?.reason }));
  signal?.addEventListener("abort", onAbort, { once: true });
  const stop = watch(video, detector, options).subscribe(result => { if (result) Deferred.complete(done, result); });
  const result = Deferred.await(done);
  void result.then(() => {
    stop();
    signal?.removeEventListener("abort", onAbort);
  });
  return result;
}
