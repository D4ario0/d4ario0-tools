import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { Scanner } from "@d4ario0/barcode/browser";
import { Ean13, ean13Reader } from "@d4ario0/barcode/ean-13";
import { Qr, qrReader } from "@d4ario0/barcode/qr";
import { photograph } from "./support/distort.ts";

afterEach(() => vi.unstubAllGlobals());

describe("Scanner", () => {
  const video = () => ({
    readyState: 4,
    videoWidth: 116,
    videoHeight: 116,
    requestVideoFrameCallback: (cb: () => void) => setTimeout(cb, 0),
  }) as unknown as HTMLVideoElement;

  const nativeWith = (supported: string[], frames: { rawValue: string; format: string }[][]) => {
    let i = 0;
    return class {
      static getSupportedFormats = async () => supported;
      constructor(readonly options: { formats: string[] }) {}
      detect = async () => frames[Math.min(i++, frames.length - 1)]!;
    };
  };

  it("uses the native detector when every format is supported", async () => {
    vi.stubGlobal("BarcodeDetector", nativeWith(["qr_code", "ean_13"], [[], [{ rawValue: "4006381333931", format: "ean_13" }]]));
    const detector = await Scanner.detector([ean13Reader]);
    expect(detector.ok && detector.value.formats).toEqual(["ean_13"]);
    if (!detector.ok) return;
    const r = await Scanner.scan(video(), detector.value);
    expect(r.ok && r.value).toEqual({ format: "ean_13", value: "4006381333931" });
  });

  it("reports Unsupported for formats nothing can read", async () => {
    vi.stubGlobal("BarcodeDetector", nativeWith(["qr_code"], [[]]));
    const r = await Scanner.nativeDetector(["qr_code", "data_matrix"]);
    expect(!r.ok && r.error._tag === "Scanner.Unsupported" && r.error.formats).toEqual(["data_matrix"]);
  });

  it("falls back to the QR reader and reads a real frame", async () => {
    vi.stubGlobal("BarcodeDetector", undefined);
    const matrix = Qr.make("HELLO WORLD").getOrThrow().modules;
    const scale = 4;
    const side = (matrix.length + 8) * scale;
    const data = new Uint8ClampedArray(side * side * 4).fill(255);
    matrix.forEach((row, y) => row.forEach((dark, x) => {
      if (!dark) return;
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
        const i = (((y + 4) * scale + dy) * side + (x + 4) * scale + dx) * 4;
        data[i] = data[i + 1] = data[i + 2] = 0;
      }
    }));
    vi.stubGlobal("OffscreenCanvas", class {
      constructor(public width: number, public height: number) {}
      getContext = () => ({ drawImage: () => {}, getImageData: () => ({ width: side, height: side, data }) });
    });
    const detector = await Scanner.detector([qrReader]);
    expect(detector.ok).toBe(true);
    if (!detector.ok) return;
    const r = await Scanner.scan(video(), detector.value);
    expect(r.ok && r.value).toEqual({ format: "qr_code", value: "HELLO WORLD" });
    expect(await Scanner.supportedFormats([qrReader])).toEqual(["qr_code"]);
  });

  const stubFrame = (frame: { width: number; height: number; data: unknown }) =>
    vi.stubGlobal("OffscreenCanvas", class {
      constructor(public width: number, public height: number) {}
      getContext = () => ({ drawImage: () => {}, getImageData: () => frame });
    });

  it("runs every reader when the browser lacks one of the formats", async () => {
    vi.stubGlobal("BarcodeDetector", nativeWith(["qr_code"], [[{ rawValue: "native", format: "qr_code" }]]));
    stubFrame(photograph(Ean13.make("400638133393").getOrThrow().modules, { scale: 3 }));
    const detector = (await Scanner.detector([qrReader, ean13Reader])).getOrThrow();
    expect(detector.formats).toEqual(["qr_code", "ean_13"]);
    expect(await detector.detect(video())).toEqual([{ format: "ean_13", value: "4006381333931" }]);
  });

  it("does not load readers the native detector makes unnecessary", async () => {
    vi.stubGlobal("BarcodeDetector", nativeWith(["ean_13"], [[]]));
    const load = vi.fn(ean13Reader);
    await Scanner.detector([Object.assign(load, { format: "ean_13" as const })]);
    expect(load).not.toHaveBeenCalled();
  });

  it("reports Unsupported when a reader cannot load, and when there are none", async () => {
    vi.stubGlobal("BarcodeDetector", undefined);
    stubFrame({ width: 1, height: 1, data: new Uint8ClampedArray(4) });
    const blocked = Object.assign(() => ean13Reader({ module: {} as WebAssembly.Module }), { format: "ean_13" as const });
    expect((await Scanner.detector([qrReader, blocked])).error).toMatchObject({ _tag: "Scanner.Unsupported", formats: ["ean_13"] });
    expect((await Scanner.detector([])).error?._tag).toBe("Scanner.Unsupported");
  });

  it("watch notifies only when the code changes and stops when unsubscribed", async () => {
    const code = (value: string): Scanner.Detected[] => [{ format: "qr_code", value }];
    const frames = [code("A"), code("A"), code("B")];
    const detect = vi.fn(async (): Promise<readonly Scanner.Detected[]> => frames.shift() ?? []);
    const seen: unknown[] = [];
    const stop = Scanner.watch(video(), { formats: ["qr_code"], detect }).subscribe(r => seen.push(r?.ok && r.value.value));
    await vi.waitFor(() => expect(seen).toEqual([undefined, "A", "B"]));
    stop();
    const calls = detect.mock.calls.length;
    await new Promise(r => setTimeout(r, 20));
    expect(detect.mock.calls.length).toBeLessThanOrEqual(calls + 1);
  });

  it("reports detector rejections as Failed and honors abort", async () => {
    const failing = { formats: ["qr_code"] as const, detect: async () => { throw new Error("boom"); } };
    const failed = await Scanner.scan(video(), failing);
    expect(!failed.ok && failed.error._tag).toBe("Scanner.Failed");

    const idle = { formats: ["qr_code"] as const, detect: async () => [] };
    const controller = new AbortController();
    const pending = Scanner.scan(video(), idle, { signal: controller.signal });
    controller.abort("user closed");
    const aborted = await pending;
    expect(!aborted.ok && aborted.error._tag === "Scanner.Aborted" && aborted.error.reason).toBe("user closed");
  });

  describe("frameGeometry", () => {
    it("uses the whole frame by default", () => {
      expect(Scanner.frameGeometry(1280, 720)).toEqual({ sx: 0, sy: 0, sw: 1280, sh: 720, dw: 1280, dh: 720 });
    });

    it("centers a square of two thirds of the shorter side", () => {
      expect(Scanner.frameGeometry(1280, 720, { region: "center" })).toEqual({ sx: 400, sy: 120, sw: 480, sh: 480, dw: 480, dh: 480 });
    });

    it("clamps a fractional region and downscales without upscaling", () => {
      const g = Scanner.frameGeometry(1000, 500, { region: { x: 0.5, y: 0.5, width: 1, height: 1 }, maxSide: 100 });
      expect(g).toMatchObject({ sx: 500, sy: 250, sw: 500, sh: 250, dw: 100, dh: 50 });
      expect(Scanner.frameGeometry(100, 100, { maxSide: 400 })).toMatchObject({ dw: 100, dh: 100 });
    });
  });

  it("crops and scales in drawImage with smoothing off", async () => {
    vi.stubGlobal("BarcodeDetector", undefined);
    const drawImage = vi.fn();
    const ctx = { drawImage, imageSmoothingEnabled: true, getImageData: () => ({ width: 4, height: 4, data: new Uint8ClampedArray(64).fill(255) }) };
    vi.stubGlobal("OffscreenCanvas", class { constructor(public width: number, public height: number) {} getContext = () => ctx; });
    const detector = await Scanner.detector([qrReader], { region: "center", maxSide: 200 });
    if (!detector.ok) throw new Error("no detector");
    const v = { ...video(), videoWidth: 1280, videoHeight: 720 } as unknown as HTMLVideoElement;
    await detector.value.detect(v);
    expect(ctx.imageSmoothingEnabled).toBe(false);
    expect(drawImage).toHaveBeenCalledWith(v, 400, 120, 480, 480, 0, 0, 200, 200);
  });

  it("switches to the readers when the native one is unavailable at runtime", async () => {
    class Broken {
      static getSupportedFormats = async () => ["qr_code"];
      detect = async () => { throw new Error("Service unavailable"); };
    }
    vi.stubGlobal("BarcodeDetector", Broken);
    const ctx = { drawImage: () => {}, getImageData: () => ({ width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) }) };
    vi.stubGlobal("OffscreenCanvas", class { constructor(public width: number, public height: number) {} getContext = () => ctx; });
    const detector = await Scanner.detector([qrReader]);
    if (!detector.ok) throw new Error("no detector");
    await expect(detector.value.detect(video())).resolves.toEqual([]);
    await expect(detector.value.detect(video())).resolves.toEqual([]);
  });

  it("rethrows native errors that are not an unavailable detector", async () => {
    class Flaky {
      static getSupportedFormats = async () => ["qr_code"];
      detect = async () => { throw new Error("boom"); };
    }
    vi.stubGlobal("BarcodeDetector", Flaky);
    const detector = await Scanner.detector([qrReader]);
    if (!detector.ok) throw new Error("no detector");
    await expect(detector.value.detect(video())).rejects.toThrow("boom");
  });

  it("reports Unsupported for a native detector that cannot read a test QR code", async () => {
    vi.stubGlobal("BarcodeDetector", nativeWith(["qr_code"], [[]]));
    const drawn: string[] = [];
    const ctx = { fillRect: (x: number, y: number, side: number) => void (side === 4 && drawn.push(`${x / 4 - 4},${y / 4 - 4}`)), fillStyle: "" };
    vi.stubGlobal("OffscreenCanvas", class { constructor(public width: number, public height: number) {} getContext = () => ctx; });
    const r = await Scanner.nativeDetector(["qr_code"], { verify: true });
    expect(!r.ok && r.error._tag).toBe("Scanner.Unsupported");
    // The built-in test code is the real one.
    const modules = Qr.make("scanner").getOrThrow().modules;
    expect(drawn).toEqual(modules.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`${x},${y}`] : []))));
    const ok = await Scanner.nativeDetector(["qr_code"], { verify: false });
    expect(ok.ok).toBe(true);
  });

  it("limits detections per second", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const detector = { formats: ["qr_code" as const], detect: async () => { calls++; return []; } };
      const v = { readyState: 4, requestVideoFrameCallback: (cb: () => void) => setTimeout(cb, 0) } as unknown as HTMLVideoElement;
      const stop = Scanner.watch(v, detector, { maxScansPerSecond: 5 }).subscribe(() => {});
      await vi.advanceTimersByTimeAsync(1000);
      stop();
      expect(calls).toBeGreaterThanOrEqual(4);
      expect(calls).toBeLessThanOrEqual(6);
    } finally {
      vi.useRealTimers();
    }
  });
});
