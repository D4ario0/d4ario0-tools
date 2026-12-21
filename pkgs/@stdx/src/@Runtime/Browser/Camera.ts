/**
 * Open a camera into a `<video>` element with failures as values. Pair it with `Reader` or
 * `Scanner` from `@d4ario0/barcode/Runtime/Browser` to read codes, and with `Permissions.watch("camera")` to
 * show UI before the browser prompt.
 *
 * Browsers expose cameras only in secure contexts (HTTPS or localhost); on iOS Safari plain
 * `http:` and `file:` never work.
 *
 * @example
 * ```ts
 * import { Camera } from "@d4ario0/stdx/Runtime/Browser";
 *
 * async function scan(video: HTMLVideoElement) {
 *   const camera = await Camera.start(video, { facing: "environment" });
 *   if (!camera.ok) return console.warn(camera.error.message);
 *   // ...
 *   camera.value.stop();
 * }
 * ```
 * @module
 */
import { Result } from "../../Result.ts";
import { TaggedError, isError } from "../../Data/TaggedErrors.ts";

/**
 * `navigator.mediaDevices` is missing: an insecure context, a non-browser runtime or an old browser.
 * @category errors
 */
export class Unsupported extends /* @__PURE__ */ TaggedError("Camera.Unsupported")<{ message: string }> {}

/**
 * The user or a permissions policy refused camera access (`NotAllowedError`, `SecurityError`).
 * @category errors
 */
export class PermissionDenied extends /* @__PURE__ */ TaggedError("Camera.PermissionDenied")<{
  message: string;
  cause: unknown;
}> {}

/**
 * No camera matches: none attached, or none with the requested `deviceId` (`NotFoundError`,
 * `OverconstrainedError`).
 * @category errors
 */
export class NoCamera extends /* @__PURE__ */ TaggedError("Camera.NoCamera")<{ message: string; cause: unknown }> {}

/**
 * The camera exists but could not start, usually because another app holds it (`NotReadableError`).
 * @category errors
 */
export class InUse extends /* @__PURE__ */ TaggedError("Camera.InUse")<{ message: string; cause: unknown }> {}

/**
 * Any other failure, including `video.play()` rejecting.
 * @category errors
 */
export class Failed extends /* @__PURE__ */ TaggedError("Camera.Failed")<{ message: string; cause: unknown }> {}

/** @category errors */
export type CameraError = Unsupported | PermissionDenied | NoCamera | InUse | Failed;

/**
 * Options for {@link start}.
 * @category configuration
 */
export interface StartOptions {
  /** Preferred camera: `environment` (rear, default) for scanning, `user` for the selfie camera. */
  readonly facing?: "environment" | "user";
  /** A specific camera from {@link devices}. Overrides `facing`. */
  readonly deviceId?: string;
  /** Preferred resolution. Defaults to 1280x720, enough for scanning without wasting CPU. */
  readonly width?: number;
  readonly height?: number;
}

/**
 * A running camera.
 * @category types
 */
export interface Running {
  readonly stream: MediaStream;
  /** Stop every track and detach the stream from the video. Safe to call twice. */
  stop(): void;
}

const mediaDevices = () => (globalThis as { navigator?: Navigator }).navigator?.mediaDevices;

const unsupported = (op: string) =>
  new Unsupported({ message: `${op}: navigator.mediaDevices is unavailable (needs a secure context)` });

const failure = (op: string) => (cause: unknown): Exclude<CameraError, Unsupported> => {
  const message = `${op}: ${isError(cause) ? cause.message : String(cause)}`;
  const name = isError(cause) ? cause.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return new PermissionDenied({ message, cause });
  if (name === "NotFoundError" || name === "OverconstrainedError") return new NoCamera({ message, cause });
  if (name === "NotReadableError") return new InUse({ message, cause });
  return new Failed({ message, cause });
};

/**
 * Open a camera and play it in `video` (muted, inline, as iOS requires for autoplay).
 * A stale `deviceId` or an unmet constraint falls back to `facing`, then to any camera; permission
 * and in-use errors fail at once.
 * @category operations
 */
export const start = /* @__PURE__ */ (/* @__PURE__ */ Result.fn("Camera.start"))(async function* (video: HTMLVideoElement, options: StartOptions = {}) {
  const api = mediaDevices();
  if (!api?.getUserMedia) return yield* unsupported(this.name);
  const size: MediaTrackConstraints = { width: { ideal: options.width ?? 1280 }, height: { ideal: options.height ?? 720 } };
  const facing: MediaTrackConstraints = { ...size, facingMode: { ideal: options.facing ?? "environment" } };
  // Most to least specific. A stale `deviceId` or an unmet constraint (OverconstrainedError) steps
  // down the list instead of failing; permission and in-use errors stop at once.
  const attempts: MediaTrackConstraints[] = [
    ...(options.deviceId ? [{ ...size, deviceId: { exact: options.deviceId } }] : []),
    facing,
    {},
  ];
  let opened: Result<MediaStream, CameraError> | undefined;
  for (const constraints of attempts) {
    opened = await Result.try(() => api.getUserMedia({ video: constraints, audio: false }), failure(this.name));
    if (opened.ok || opened.error._tag !== "Camera.NoCamera") break;
  }
  const stream = yield* opened!;
  const stop = () => {
    for (const track of stream.getTracks()) track.stop();
    if (video.srcObject === stream) video.srcObject = null;
  };
  video.muted = true;
  video.playsInline = true;
  video.disablePictureInPicture = true;
  video.srcObject = stream;
  const played = await Result.try(() => video.play(), failure(this.name));
  if (!played.ok) {
    stop();
    return yield* played;
  }
  const running: Running = { stream, stop };
  return running;
});

/**
 * List cameras. Labels are empty until the user has granted camera access once.
 * @category operations
 */
export const devices = /* @__PURE__ */ (/* @__PURE__ */ Result.fn("Camera.devices"))(async function* () {
  const api = mediaDevices();
  if (!api?.enumerateDevices) return yield* unsupported(this.name);
  const all = yield* Result.try(() => api.enumerateDevices(), failure(this.name));
  return all.filter(device => device.kind === "videoinput");
});
