import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { Reader } from "@d4ario0/barcode/browser";
import { ean13Reader } from "@d4ario0/barcode/lazy";
import type { Scanner } from "@d4ario0/barcode/browser";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Track = {
  stop: ReturnType<typeof vi.fn>;
  getSettings: () => { torch?: boolean };
  getCapabilities?: () => object;
  applyConstraints: ReturnType<typeof vi.fn>;
};

const setup = (trackOptions: { torch?: boolean; staysLit?: boolean } = {}) => {
  const tracks: Track[] = [];
  const getUserMedia = vi.fn(async () => {
    let lit = false;
    const track: Track = {
      stop: vi.fn(),
      getSettings: () => (trackOptions.torch ? { torch: lit } : {}),
      getCapabilities: () => (trackOptions.torch ? { torch: true } : {}),
      applyConstraints: vi.fn(async ({ advanced }: { advanced: { torch: boolean }[] }) => {
        // A browser that ignores `torch: false` stays lit until the stream closes.
        lit = advanced[0]!.torch || (trackOptions.staysLit ? lit : false);
      }),
    };
    tracks.push(track);
    return { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
  });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const listeners = new Map<string, Set<() => void>>();
  const doc = {
    hidden: false,
    addEventListener: (type: string, fn: () => void) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn),
    removeEventListener: (type: string, fn: () => void) => void listeners.get(type)?.delete(fn),
  };
  vi.stubGlobal("document", doc);
  const setHidden = (hidden: boolean) => {
    doc.hidden = hidden;
    listeners.get("visibilitychange")?.forEach(fn => fn());
  };
  const video = {
    readyState: 4,
    srcObject: null,
    muted: false,
    playsInline: false,
    play: async () => {},
    requestVideoFrameCallback: (cb: () => void) => setTimeout(cb, 5),
  } as unknown as HTMLVideoElement;
  return { tracks, getUserMedia, video, setHidden, listeners };
};

const repeating = (value: string): Scanner.Detector => ({
  formats: ["qr_code"],
  detect: async () => [{ format: "qr_code", value }],
});

describe("Reader", () => {
  it("starts, reads, and reports a repeated code once inside the duplicate window", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { video } = setup();
    const reader = Reader.create(video, { detector: repeating("T-1"), duplicateWindowMs: 1000 });
    const seen: string[] = [];
    reader.result.subscribe(scan => scan && seen.push(scan.value));
    const started = await reader.start();
    expect(started.ok).toBe(true);
    expect(reader.status.get()).toBe("running");
    await vi.advanceTimersByTimeAsync(500);
    expect(seen).toEqual(["T-1"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen).toEqual(["T-1", "T-1"]);
    reader.dispose();
  });

  it("calls onScan for accepted codes until it is disposed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { video } = setup();
    const onScan = vi.fn();
    const reader = Reader.create(video, { detector: repeating("T-1"), duplicateWindowMs: 1000, onScan });
    expect(onScan).not.toHaveBeenCalled();
    await reader.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onScan).toHaveBeenCalledWith(expect.objectContaining({ format: "qr_code", value: "T-1" }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(onScan).toHaveBeenCalledTimes(2);
    reader.dispose();
    await vi.advanceTimersByTimeAsync(3000);
    expect(onScan).toHaveBeenCalledTimes(2);
  });

  it("loads the readers again after they failed", async () => {
    const { video } = setup();
    const load = vi.fn(() => ean13Reader({ module: {} as WebAssembly.Module }));
    const failing = Object.assign(load, { format: "ean_13" as const });
    vi.stubGlobal("OffscreenCanvas", class { getContext = () => ({}); });
    const reader = Reader.create(video, { readers: [failing] });
    expect((await reader.start()).error?._tag).toBe("Scanner.Unsupported");
    expect((await reader.start()).error?._tag).toBe("Scanner.Unsupported");
    expect(load).toHaveBeenCalledTimes(2);
    reader.dispose();
  });

  it("reports a denied camera as an error state", async () => {
    const { video, getUserMedia } = setup();
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error("no"), { name: "NotAllowedError" }));
    const reader = Reader.create(video, { detector: repeating("x") });
    const r = await reader.start();
    expect(!r.ok && r.error._tag).toBe("Camera.PermissionDenied");
    expect(reader.status.get()).toBe("error");
    expect(reader.error.get()?._tag).toBe("Camera.PermissionDenied");
    reader.dispose();
  });

  it("releases the camera when stopped while starting", async () => {
    const { video, tracks } = setup();
    const reader = Reader.create(video, { detector: repeating("x") });
    const pending = reader.start();
    reader.stop();
    await pending;
    expect(reader.status.get()).toBe("idle");
    expect(tracks.every(t => t.stop.mock.calls.length > 0)).toBe(true);
    reader.dispose();
  });

  it("toggles the torch when the camera reports one", async () => {
    const { video, tracks } = setup({ torch: true });
    const reader = Reader.create(video, { detector: repeating("x") });
    await reader.start();
    expect(reader.flash.get()).toEqual({ available: true, on: false });
    const on = await reader.toggleFlash();
    expect(on.ok && on.value).toBe(true);
    expect(tracks[0]!.applyConstraints).toHaveBeenCalledWith({ advanced: [{ torch: true }] });
    const off = await reader.toggleFlash();
    expect(off.ok && off.value).toBe(false);
    expect(reader.flash.get()).toEqual({ available: true, on: false });
    reader.dispose();
  });

  it("restarts the camera when the torch stays lit after torch: false", async () => {
    const { video, getUserMedia } = setup({ torch: true, staysLit: true });
    const reader = Reader.create(video, { detector: repeating("x") });
    await reader.start();
    await reader.toggleFlash();
    const off = await reader.toggleFlash();
    expect(off.ok && off.value).toBe(false);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(reader.status.get()).toBe("running");
    reader.dispose();
  });

  it("reports the torch as unavailable and refuses to toggle it", async () => {
    const { video } = setup();
    const reader = Reader.create(video, { detector: repeating("x") });
    await reader.start();
    expect(reader.flash.get().available).toBe(false);
    const r = await reader.toggleFlash();
    expect(!r.ok && r.error._tag).toBe("Reader.FlashFailed");
    reader.dispose();
  });

  it("pauses while the page is hidden and resumes when it is visible", async () => {
    const { video, tracks, getUserMedia, setHidden } = setup();
    const reader = Reader.create(video, { detector: repeating("x") });
    await reader.start();
    setHidden(true);
    expect(reader.status.get()).toBe("paused");
    expect(tracks[0]!.stop).toHaveBeenCalled();
    setHidden(false);
    await vi.waitFor(() => expect(reader.status.get()).toBe("running"));
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    reader.dispose();
  });

  it("stays running while hidden when pauseWhenHidden is false, and dispose removes the listener", async () => {
    const { video, setHidden, listeners } = setup();
    const reader = Reader.create(video, { detector: repeating("x"), pauseWhenHidden: false });
    await reader.start();
    setHidden(true);
    expect(reader.status.get()).toBe("running");
    reader.dispose();
    expect(listeners.get("visibilitychange")?.size).toBe(0);
  });
});

describe("Reader.isDuplicate", () => {
  const last = { format: "qr_code", value: "a", at: 1000 } as const;
  it("matches the same code inside the window only", () => {
    expect(Reader.isDuplicate(last, { format: "qr_code", value: "a" }, 1500, 1000)).toBe(true);
    expect(Reader.isDuplicate(last, { format: "qr_code", value: "a" }, 2000, 1000)).toBe(false);
    expect(Reader.isDuplicate(last, { format: "qr_code", value: "b" }, 1100, 1000)).toBe(false);
    expect(Reader.isDuplicate(undefined, { format: "qr_code", value: "a" }, 1100, 1000)).toBe(false);
  });
});
