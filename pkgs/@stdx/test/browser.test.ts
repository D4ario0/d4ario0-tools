import { afterEach, describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { isPanic, type Result } from "@d4ario0/stdx";
import { Camera, Clipboard, Geolocation, Permissions, Print } from "@d4ario0/stdx/Runtime/Browser";

afterEach(() => vi.unstubAllGlobals());

const domError = (name: string, message = name) => Object.assign(new Error(message), { name });

describe("Clipboard", () => {
  it("reports Unsupported without navigator.clipboard", async () => {
    vi.stubGlobal("navigator", {});
    const r = await Clipboard.readText();
    expect(!r.ok && r.error._tag).toBe("Clipboard.Unsupported");
  });

  it("round-trips text", async () => {
    let stored = "";
    vi.stubGlobal("navigator", {
      clipboard: { writeText: async (t: string) => void (stored = t), readText: async () => stored },
    });
    expect((await Clipboard.writeText("hi")).ok).toBe(true);
    const r = await Clipboard.readText();
    expect(r.ok && r.value).toBe("hi");
    expectTypeOf(r).toEqualTypeOf<Result<string, Clipboard.ClipboardError>>();
  });

  it("maps NotAllowedError to PermissionDenied and the rest to Failed", async () => {
    vi.stubGlobal("navigator", {
      clipboard: {
        readText: async () => { throw domError("NotAllowedError", "Document is not focused"); },
        write: async () => { throw domError("DataError"); },
      },
    });
    const denied = await Clipboard.readText();
    expect(!denied.ok && denied.error._tag).toBe("Clipboard.PermissionDenied");
    expect(!denied.ok && denied.error.message).toBe("Clipboard.readText: Document is not focused");
    const failed = await Clipboard.write([]);
    expect(!failed.ok && failed.error._tag).toBe("Clipboard.Failed");
  });
});

describe("Geolocation", () => {
  const position = { coords: { latitude: 1, longitude: 2 }, timestamp: 0 } as GeolocationPosition;

  it("resolves the current position", async () => {
    vi.stubGlobal("navigator", {
      geolocation: { getCurrentPosition: (ok: PositionCallback) => ok(position) },
    });
    const r = await Geolocation.current({ timeout: 10 });
    expect(r.ok && r.value).toBe(position);
    expectTypeOf(r).toEqualTypeOf<Result<GeolocationPosition, Geolocation.GeolocationError>>();
  });

  it.each([
    [1, "Geolocation.PermissionDenied"],
    [2, "Geolocation.PositionUnavailable"],
    [3, "Geolocation.Timeout"],
  ])("maps error code %i to %s", async (code, tag) => {
    vi.stubGlobal("navigator", {
      geolocation: {
        getCurrentPosition: (_: PositionCallback, fail: PositionErrorCallback) =>
          fail({ code, message: "nope" } as GeolocationPositionError),
      },
    });
    const r = await Geolocation.current();
    expect(!r.ok && r.error._tag).toBe(tag);
  });

  it("runs watchPosition only while subscribed", () => {
    const clearWatch = vi.fn();
    let push: PositionCallback = () => {};
    let fail: PositionErrorCallback = () => {};
    vi.stubGlobal("navigator", {
      geolocation: {
        watchPosition: (ok: PositionCallback, err: PositionErrorCallback) => ((push = ok), (fail = err), 7),
        clearWatch,
      },
    });
    const watch = Geolocation.watch();
    const seen: unknown[] = [];
    const stop = watch.subscribe(r => seen.push(r === undefined ? r : r.ok ? r.value : r.error._tag));
    push(position);
    fail({ code: 3, message: "slow" } as GeolocationPositionError);
    expect(clearWatch).not.toHaveBeenCalled();
    stop();
    expect(seen).toEqual([undefined, position, "Geolocation.Timeout"]);
    expect(clearWatch).toHaveBeenCalledWith(7);

    vi.stubGlobal("navigator", {});
    const tags: unknown[] = [];
    Geolocation.watch().subscribe(r => tags.push(r && !r.ok && r.error._tag))();
    expect(tags).toEqual(["Geolocation.Unsupported"]);
  });
});

describe("Print", () => {
  it("reports Unsupported without window.print", () => {
    const r = Print.print();
    expect(!r.ok && r.error._tag).toBe("Print.Unsupported");
  });

  it("marks the element, prints, and cleans up on afterprint", () => {
    const events = new EventTarget();
    const head: unknown[] = [];
    const style = { textContent: "", remove: vi.fn() };
    const attrs = new Set<string>();
    const element = {
      isConnected: true,
      setAttribute: (n: string) => attrs.add(n),
      removeAttribute: (n: string) => attrs.delete(n),
    } as unknown as Element;
    const print = vi.fn(() => {
      expect(attrs.size).toBe(1);
      events.dispatchEvent(new Event("afterprint"));
    });
    vi.stubGlobal("print", print);
    vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
    vi.stubGlobal("removeEventListener", events.removeEventListener.bind(events));
    vi.stubGlobal("document", { createElement: () => style, head: { append: (n: unknown) => head.push(n) } });

    expect(Print.printElement(element).ok).toBe(true);
    expect(print).toHaveBeenCalledOnce();
    expect(head).toEqual([style]);
    expect(style.textContent).toContain("@media print");
    expect(style.remove).toHaveBeenCalledOnce();
    expect(attrs.size).toBe(0);

    let thrown: unknown;
    try { Print.printElement({ isConnected: false } as Element); } catch (e) { thrown = e; }
    expect(isPanic(thrown)).toBe(true);
  });

  it("printing tracks beforeprint/afterprint", () => {
    const events = new EventTarget();
    vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
    const seen: boolean[] = [];
    const printing = Print.printing();
    expect(Print.printing()).toBe(printing);
    printing.subscribe(p => seen.push(p));
    events.dispatchEvent(new Event("beforeprint"));
    events.dispatchEvent(new Event("afterprint"));
    expect(seen).toEqual([false, true, false]);
  });
});

describe("Permissions", () => {
  const statusOf = (state: PermissionState) => Object.assign(new EventTarget(), { state }) as PermissionStatus & { state: PermissionState };

  it("reports Unsupported without navigator.permissions", async () => {
    vi.stubGlobal("navigator", {});
    const r = await Permissions.query("geolocation");
    expect(!r.ok && r.error._tag).toBe("Permissions.Unsupported");
  });

  it("queries the state, normalizing names to descriptors", async () => {
    const query = vi.fn(async () => statusOf("prompt"));
    vi.stubGlobal("navigator", { permissions: { query } });
    const r = await Permissions.query("geolocation");
    expect(r.ok && r.value).toBe("prompt");
    expect(query).toHaveBeenCalledWith({ name: "geolocation" });
    expectTypeOf(r).toEqualTypeOf<Result<PermissionState, Permissions.PermissionsError>>();
  });

  it("maps TypeError to UnsupportedPermission and the rest to Failed", async () => {
    const query = vi.fn()
      .mockRejectedValueOnce(new TypeError("unknown name"))
      .mockRejectedValueOnce(domError("InvalidStateError"));
    vi.stubGlobal("navigator", { permissions: { query } });
    const unknown = await Permissions.query("clipboard-read");
    expect(!unknown.ok && unknown.error._tag === "Permissions.UnsupportedPermission" && unknown.error.permission).toBe("clipboard-read");
    const failed = await Permissions.query({ name: "push", userVisibleOnly: true });
    expect(!failed.ok && failed.error._tag).toBe("Permissions.Failed");
  });

  it("watches change events only while subscribed", async () => {
    const status = statusOf("prompt");
    const query = vi.fn(async () => status);
    vi.stubGlobal("navigator", { permissions: { query } });
    const ref = Permissions.watch("notifications");
    const seen: unknown[] = [];
    const stop = ref.subscribe(r => seen.push(r && (r.ok ? r.value : r.error._tag)));
    await vi.waitFor(() => expect(seen).toEqual([undefined, "prompt"]));
    status.state = "granted";
    status.dispatchEvent(new Event("change"));
    stop();
    status.state = "denied";
    status.dispatchEvent(new Event("change"));
    expect(seen).toEqual([undefined, "prompt", "granted"]);
    expect(query).toHaveBeenCalledOnce();
  });

  it("ignores a query that settles after the last unsubscribe", async () => {
    let resolve: (s: PermissionStatus) => void = () => {};
    vi.stubGlobal("navigator", { permissions: { query: () => new Promise<PermissionStatus>(r => (resolve = r)) } });
    const ref = Permissions.watch("geolocation");
    ref.subscribe(() => {})();
    const status = statusOf("granted");
    const add = vi.spyOn(status, "addEventListener");
    resolve(status);
    await new Promise(r => setTimeout(r, 0));
    expect(ref.get()).toBeUndefined();
    expect(add).not.toHaveBeenCalled();
  });
});

describe("Camera", () => {
  const fakeVideo = (play = async () => {}) =>
    ({ play, srcObject: null, muted: false, playsInline: false }) as unknown as HTMLVideoElement;

  it("reports Unsupported without mediaDevices", async () => {
    vi.stubGlobal("navigator", {});
    const r = await Camera.start(fakeVideo());
    expect(!r.ok && r.error._tag).toBe("Camera.Unsupported");
  });

  it.each([
    ["NotAllowedError", "Camera.PermissionDenied"],
    ["NotFoundError", "Camera.NoCamera"],
    ["OverconstrainedError", "Camera.NoCamera"],
    ["NotReadableError", "Camera.InUse"],
    ["AbortError", "Camera.Failed"],
  ])("maps %s to %s", async (name, tag) => {
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => { throw domError(name); } } });
    const r = await Camera.start(fakeVideo());
    expect(!r.ok && r.error._tag).toBe(tag);
  });

  it("plays the stream inline and stops every track", async () => {
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    const getUserMedia = vi.fn(async () => stream);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    const video = fakeVideo();
    const r = await Camera.start(video, { deviceId: "cam-2" });
    expect(r.ok).toBe(true);
    expect(getUserMedia.mock.calls[0]).toEqual([{
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, deviceId: { exact: "cam-2" } },
      audio: false,
    }]);
    expect(video.srcObject).toBe(stream);
    expect(video.muted && video.playsInline).toBe(true);
    if (r.ok) r.value.stop();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(video.srcObject).toBeNull();
  });

  it("steps down from a stale deviceId to facing, then to any camera", async () => {
    const stream = { getTracks: () => [] } as unknown as MediaStream;
    const getUserMedia = vi.fn()
      .mockRejectedValueOnce(domError("OverconstrainedError"))
      .mockRejectedValueOnce(domError("NotFoundError"))
      .mockResolvedValueOnce(stream);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    const r = await Camera.start(fakeVideo(), { deviceId: "gone" });
    expect(r.ok).toBe(true);
    expect(getUserMedia.mock.calls.map(([c]) => c.video)).toEqual([
      { width: { ideal: 1280 }, height: { ideal: 720 }, deviceId: { exact: "gone" } },
      { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: { ideal: "environment" } },
      {},
    ]);
  });

  it("does not retry after a permission or in-use error", async () => {
    const getUserMedia = vi.fn(async () => { throw domError("NotAllowedError"); });
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    const r = await Camera.start(fakeVideo());
    expect(!r.ok && r.error._tag).toBe("Camera.PermissionDenied");
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it("releases the camera when play() rejects", async () => {
    const track = { stop: vi.fn() };
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
    const r = await Camera.start(fakeVideo(async () => { throw domError("NotAllowedError"); }));
    expect(!r.ok && r.error._tag).toBe("Camera.PermissionDenied");
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("lists only video inputs", async () => {
    vi.stubGlobal("navigator", {
      mediaDevices: { enumerateDevices: async () => [{ kind: "audioinput" }, { kind: "videoinput", deviceId: "a" }] },
    });
    const r = await Camera.devices();
    expect(r.ok && r.value).toEqual([{ kind: "videoinput", deviceId: "a" }]);
  });
});
