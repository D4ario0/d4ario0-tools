# @d4ario0/barcode

QR codes and barcodes: encode payloads and symbols, render them as SVG or PNG, decode QR codes from pixels, and scan from a camera in the browser. Pure TypeScript on `@d4ario0/stdx`, no runtime dependencies.

| Module | Use it for |
|---|---|
| `Qr` | Encode text as a QR matrix, render it as SVG or PNG, decode QR codes from RGBA pixels |
| `Base45` | RFC 9285 base45, the payload encoding for QR alphanumeric mode (EU vaccination certificates, for example) |
| `Barcode` | Encode Code 128, GS1-128, EAN-13, EAN-8, UPC-A, ITF, ITF-14 and Code 39, and render them as SVG or PNG |
| `Reader` (`@d4ario0/barcode/Runtime/Browser`) | A camera scanner without UI: camera, scanning, torch and duplicate window as `Ref`s |
| `Scanner` (`@d4ario0/barcode/Runtime/Browser`) | The pieces under `Reader`: detectors, `watch` and `scan` on a `<video>` |

Everything that can fail in an expected way returns a `Result` with tagged errors. Defects throw `Panic`.

## QR codes

```ts
import { Qr } from "@d4ario0/barcode";

const svg = Qr.encode("https://example.com", { ecc: "quartile" }).map(matrix => Qr.toSvg(matrix, { title: "Example" }));
const matrix = Qr.encode("HELLO").getOrThrow();
const png = await Qr.toPng(matrix, { moduleSize: 8 }); // Result of the PNG bytes; works on the server
```

`Qr.encode(text, options)` returns the module matrix without quiet zone, or `DataTooLong` or `InvalidInput`.

| Option | Default | Meaning |
|---|---|---|
| `ecc` | `"medium"` | Error correction: `low`, `medium`, `quartile`, `high` (about 7, 15, 25, 30 % recoverable) |
| `encoding` | smallest single mode | `numeric`, `alphanumeric`, `byte`, or `mixed` to split into the cheapest segments |
| `version` | smallest that fits | Fix the symbol size, 1 to 40 |
| `mask` | lowest penalty | Fix the mask pattern, 0 to 7 |

`Qr.toSvg` and `Qr.toPng` take `moduleSize`, `quietZone`, `color` and `background`; `toSvg` also takes `title` and returns a string, `toPng` is async. Both throw `Panic` on a non-rectangular matrix or an invalid size (a non-integer `moduleSize` for PNG, an unparseable color).

```ts
const found = Qr.decode(context.getImageData(0, 0, width, height), { effort: Infinity, timeLimit: Infinity });
if (!found.ok) found.error._tag; // "Qr.NotFound" | "Qr.InvalidImage"
```

`Qr.decode(image, options)` reads the first QR code in RGBA or RGB pixels (an `ImageData` fits).

| Option | Default | Meaning |
|---|---|---|
| `effort` | `1` | `1` does only mandatory work; larger values admit more retry hypotheses; `Infinity` tries all |
| `timeLimit` | one 60 FPS frame (about 16.7 ms) | Milliseconds for optional retries |

Use the defaults for camera frames. For photos and uploads use `{ effort: Infinity, timeLimit: Infinity }`. With a time limit the result depends on machine speed, so tests should use `Infinity`. Images rendered at 1 px per module are too small; scale them up at least 2x. Inverted codes (light on dark) are read as well.

On a 1280x720 frame the decoder takes about 2 ms on a desktop CPU. Measure on your target phones: the default `Scanner` path runs it on the main thread.

## Camera scanning

`Reader` holds a scanner's logic and renders nothing. You provide the `<video>`, the layout, the center zone and the buttons.

```ts
import { Reader } from "@d4ario0/barcode/Runtime/Browser";

const reader = Reader.create(video, { region: "center", maxSide: 480, maxScansPerSecond: 8 });
reader.result.subscribe(scan => scan && open(scan.value)); // duplicates inside 1500 ms are dropped
reader.status.subscribe(render);                           // idle | starting | running | paused | error
reader.flash.subscribe(({ available, on }) => render(available, on));
await reader.start();
await reader.toggleFlash();
reader.dispose();
```

| Ref | Value |
|---|---|
| `status` | `idle`, `starting`, `running`, `paused` (page hidden, camera released) or `error` |
| `error` | `Camera.*`, `Scanner.Unsupported` or `Scanner.Failed` for the last `error` status |
| `result` | The latest accepted `{ format, value, at }`. `at` is new for every accepted read, so scanning one ticket twice notifies twice |
| `flash` | `{ available, on }`. `available` is known only while running |

| Option | Default | Meaning |
|---|---|---|
| `formats` | `["qr_code"]` | Formats to read. Linear barcodes need the browser's native `BarcodeDetector` |
| `region` | whole frame | `"center"` (a centered square of two thirds of the shorter side) or `{ x, y, width, height }` as fractions of the frame |
| `maxSide` | native size | Shrink the decoded area so its longer side is at most this many pixels |
| `maxScansPerSecond` | none | Limit detections to save battery |
| `duplicateWindowMs` | `1500` | The same value inside this window is reported once; `0` reports every read |
| `pauseWhenHidden` | `true` | Release the camera while the page is hidden and reopen it after |
| `facing`, `deviceId` | `environment` | Camera choice. A stale `deviceId` falls back to `facing`, then to any camera |
| `verifyNative` | `false` | Decode a generated QR code with the native detector first and fall back if it cannot read it |
| `detector` | `Scanner.detector(formats)` | A custom `Scanner.Detector`, for example one that decodes in a Web Worker |

Notes:

- `start()` and `toggleFlash()` return `AsyncResult`s. `stop()` is safe at any time, including while starting.
- The torch is shown as `available` when the track reports it. Turning it off applies `torch: false` and, if the track still reports the torch lit, closes and reopens the camera. The restart path is covered by tests with mocks; it has not been verified on devices.
- Permission and in-use errors stop at once. They are not retried.

### Detectors

`Scanner.detector(formats, options)` picks the native `BarcodeDetector` when the browser supports every requested format. For `qr_code` alone it otherwise uses the bundled decoder. If the native detector throws "not implemented" or "service unavailable" while scanning, it switches to the bundled decoder for the rest of its life. `Scanner.qrDetector(options)` is the bundled decoder alone: it crops and scales on the canvas (`drawImage` with smoothing off) so `getImageData` copies only the region. `Scanner.watch(video, detector, { maxScansPerSecond, distinct })` and `Scanner.scan(video, detector, { signal })` run any `Detector` over a video; `watch` does not scan while the page is hidden.

Pair them with `Camera` from `@d4ario0/stdx/Runtime/Browser` if you do not use `Reader`.

## Bundle size

Import from a subpath to keep the decoder out of an encode-only bundle:

```ts
import { encode, toSvg } from "@d4ario0/barcode/Qr";
```

Measured with esbuild 0.28.2, minified, platform neutral, `@d4ario0/stdx` bundled in:

| Entry | Minified | Gzip |
|---|---|---|
| `encode` from `@d4ario0/barcode/Qr` | 20.3 KB | 8.0 KB |
| `toSvg` from `@d4ario0/barcode/Qr` | 14.9 KB | 5.5 KB |
| `Qr.encode` through `import { Qr } from "@d4ario0/barcode"` | 64.2 KB | 26.4 KB |

esbuild keeps every member of `Qr` when it comes through the root's `export * as Qr`, so the root import pulls the decoder in. I have not measured Rollup or Rolldown. Exported `Result.fn` constants carry `/* @__PURE__ */` annotations so a bundler can drop them when unused.

## Ported and vendored code

The QR encoder and decoder are ported from [paulmillr/qr](https://github.com/paulmillr/qr) (commit in `NOTICE`): the code lives in `src/_internal/qr` and is ours to change. See `src/_internal/qr/README.md` for the layout, what differs from upstream, and how it is tested. The 1D encoders are vendored from `productdevbook/etiket`; `pnpm vendor:barcodes <etiket ref>` at the repository root refreshes them. Licenses and commits are in `NOTICE` and next to each copy. New symbologies are added by vendoring more of etiket and wrapping it in the `Result` API.

QR Code is a registered trademark of DENSO WAVE INCORPORATED in Japan and other countries.

## Development

In this directory:

```sh
pnpm -s run typecheck            # src, strict, noUncheckedIndexedAccess
pnpm exec tsc -p tsconfig.test.json
pnpm -s run check:runtime
pnpm -s test
node test/support/bench-qr.ts    # rough speed of encode, toSvg and a 720p decode
```

`pnpm vectors:qr` at the repository root downloads the QR regression corpus (about 210 MB, not committed). Without it the vector tests skip.

## License

[Apache-2.0](./LICENSE). Third-party code is vendored under `src/_internal/shims/` with its license and credited in [NOTICE](./NOTICE).
