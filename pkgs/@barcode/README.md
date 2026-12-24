# @d4ario0/barcode

QR codes and barcodes, one entrypoint per format: write them, draw them as SVG, PNG or terminal text, read them from pixels, and scan them with a camera in the browser. Depends on `@d4ario0/stdx` only.

```sh
pnpm add @d4ario0/barcode @d4ario0/stdx
```

Guides, a live camera demo and the API reference: [d4ario0.github.io/d4ario0-tools/barcode](https://d4ario0.github.io/d4ario0-tools/barcode/).

| Import | Writer | Reader | Format |
|---|---|---|---|
| `/qr` | `Qr` | `qrReader` | QR code |
| `/code-128` | `Code128` | `code128Reader` | Code 128, any ASCII text |
| `/ean-13` | `Ean13` | `ean13Reader` | EAN-13, retail |
| `/ean-8` | `Ean8` | `ean8Reader` | EAN-8, small packages |
| `/upc-a` | `UpcA` | `upcAReader` | UPC-A, retail in North America |
| `/lazy` | | all five | The same readers, downloaded on first use. For camera scanning |
| `/renderer` | | | `svg`, `png`, `terminal`, or your own |
| `/base45` | | | RFC 9285 base45, the payload encoding for QR alphanumeric mode (EU vaccination certificates, for example) |
| `/browser` | | | `Reader`, a camera scanner without UI, and `Scanner`, the pieces under it |

The root exports the writers, `Renderer` and `Base45`. It does not export the readers, so it never brings one into a bundle.

Need another format (GS1-128, ITF, ITF-14, Code 39)? Use [etiket](https://github.com/productdevbook/etiket).

Everything that can fail in an expected way returns a `Result` with tagged errors. A wrong option is a mistake in the code and throws a `Panic`.

## Making codes

```ts
import { Ean13, Qr } from "@d4ario0/barcode";
import { png, svg, terminal } from "@d4ario0/barcode/renderer";

const image = Qr.make("https://example.com").render(svg({ size: 200 })); // a string

const qr = Qr.make("HELLO", { recovery: "H" });
await qr.render(png({ moduleSize: 8 })); // Result of the PNG bytes; needs no canvas
console.log(qr.render(terminal()));

const code = Ean13.make("400638133393").getOrThrow();
code.text; // "4006381333931", with the check digit
code.render(svg({ barHeight: 60 }));
```

`Qr.make(text, options)` returns the code. A `Qr` has `text`, `modules` (without quiet zone), `version`, `recovery` and `mask`.

| Option | Default | Meaning |
|---|---|---|
| `recovery` | `"M"` | Error correction: `L`, `M`, `Q`, `H` (about 7, 15, 25, 30 % recoverable) |
| `encoding` | smallest single mode | `numeric`, `alphanumeric`, `byte`, or `mixed` to split into the cheapest segments |
| `version` | smallest that fits | Fix the symbol size, 1 to 40 |
| `mask` | lowest penalty | Fix the mask pattern, 0 to 7 |

**Size limit.** Longer text is cut to what fits, never inside a character. The code still scans, with the wrong content if it was a link, so compare `qr.text` with your text when it can be long. The most a code holds:

| `recovery` | Bytes of UTF-8 | Alphanumeric characters | Digits |
|---|---|---|---|
| `L` | 2,953 | 4,296 | 7,089 |
| `M` (default) | 2,331 | 3,391 | 5,596 |
| `Q` | 1,663 | 2,420 | 3,993 |
| `H` | 1,273 | 1,852 | 3,057 |

`Ean13.make`, `Ean8.make` and `UpcA.make` take the digits with or without the check digit. A wrong one is `CheckDigitMismatch`; letters and other lengths are `InvalidInput`. `Code128.make` takes ASCII text, control characters included, and picks the shortest mix of its character sets. An empty text or a character above 127 is `InvalidInput`.

## In a component

`make` and `render` are synchronous and pure, so the framework's own reactivity is enough. The SVG escapes titles, text and colors, so it is safe to insert as HTML.

```tsx
// React
function QrCode({ url }: { url: string }) {
  const html = Qr.make(url).render(svg());
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}
```

```vue
<script setup lang="ts">
const props = defineProps<{ url: string }>();
const html = computed(() => Qr.make(props.url).render(svg()));
</script>

<template><div v-html="html" /></template>
```

```svelte
<script lang="ts">
  let { url }: { url: string } = $props();
  let html = $derived(Qr.make(url).render(svg()));
</script>

{@html html}
```

## Renderers

| Option | `svg` | `png` | `terminal` | Meaning |
|---|---|---|---|---|
| `quietZone` | yes | yes | yes | Margin in modules: 4 for QR codes, 11 for barcodes |
| `moduleSize` | yes | whole px | | Size of one module: 4 px for QR codes, 2 for barcodes |
| `size` | yes | | | Width of the whole image in px, instead of `moduleSize` |
| `color`, `background` | any CSS color | hex | | `#000` on `#fff`; `background` also takes `transparent` |
| `title`, `fontFamily` | yes | | | Accessible name, and the font of barcode text |
| `dots`, `corners` | yes | | | QR code style, below |
| `barHeight` | yes | yes | yes | Barcodes: height in modules, 50 (16 in the terminal) |
| `showText` | yes | yes | | Barcodes: the text under the bars |
| `invert` | | | yes | For terminals with dark text on a light background |

```ts
svg({
  dots: "round",
  corners: { shape: "round", topLeft: { shape: "round", color: "#c00" } }, // a named corner overrides the rest
});
```

The tests draw every style and read it back with `qrReader`. In a manual run through librsvg (4 text lengths, 4 recovery levels, 200, 300 and 600 px), each styled variant read 47 of 48 images and the plain one 48; the miss was a 420-character text at under 2 px per module. That is our decoder on clean images, not a phone camera. Round dots cover less area than squares, so use `recovery: "Q"` or `"H"` with them and test a print.

A renderer is an object with a `render` method. It gets plain data and can return anything:

```ts
import type { Renderer } from "@d4ario0/barcode/renderer";

const ascii: Renderer<string> = {
  render: ({ modules }) => modules.map(row => row.map(dark => (dark ? "##" : "  ")).join("")).join("\n"),
};
```

## Reading from pixels

```ts
import { ean13Reader } from "@d4ario0/barcode/ean-13";

const reader = await ean13Reader(); // compiles the module once and keeps it
if (reader.ok) {
  const found = reader.value.read(context.getImageData(0, 0, width, height)); // synchronous
  if (!found.ok) found.error._tag; // "Barcode.NotFound" | "Barcode.InvalidImage"
}
```

`read(image)` returns the text of one code in RGBA or RGB pixels, up to 4096 x 4096 (an `ImageData` fits). Every reader has the same shape. `scan(image)` does the same for frame loops, where a miss is normal: it returns `undefined` instead of an error. They are Rust compiled to WebAssembly.

Loading returns `Barcode.Unsupported` where WebAssembly cannot be compiled, for example under a content security policy without `wasm-unsafe-eval`. Cloudflare Workers never compile from bytes, so pass the module there:

```ts
import module from "@d4ario0/barcode/ean-13.wasm";
const reader = await ean13Reader({ module });
```

### Linear barcodes

- Codes may be upside down and tilted as long as one horizontal line crosses every bar. Sideways codes are not read, and neither are light bars on a dark background.
- They need about 2 px per module, and 5 modules of light margin on both sides.
- A text is reported only when its check digit fits and two rows of the image agree on it. A miss is more likely than a wrong read.
- `ean13Reader` reads UPC-A codes as EAN-13 with a leading zero. `upcAReader` reads only those, without the zero.
- `code128Reader` also reads GS1-128: later FNC1 characters become the group separator `\x1d`. It does not report codes with characters above 127.

On our own symbols, drawn and then distorted, tilt up to 15 degrees, uneven light, ink spread and moderate noise were read every time, and so was blur up to a third of a module. With a blur of half a module 90 % or more were read in clean images, and few in noisy ones. Stronger blur is rarely read. None of these images, and none of 536 photos without a linear barcode, gave a wrong text. Real photos of barcodes are untested.

A 1280x720 frame took 1.4 ms with a code in it, 3 ms when blank and 12 to 27 ms for pure noise, the worst case (desktop CPU, Node 26).

### QR codes

| Option of `read` | Default | Meaning |
|---|---|---|
| `effort` | `1` | `1` does only mandatory work; larger values admit more retry hypotheses; `Infinity` tries all |
| `timeLimit` | one 60 FPS frame (about 16.7 ms) | Milliseconds for optional retries |

Use the defaults for camera frames. For photos and uploads use `{ effort: Infinity, timeLimit: Infinity }`. With a time limit the result depends on machine speed, so tests should use `Infinity`. Images rendered at 1 px per module are too small; scale them up at least 2x. Inverted codes (light on dark) are read as well.

A 1280x720 frame takes about 1.3 ms with a code in it and 2.7 ms without (desktop CPU, Node 26).

## Camera scanning

`Reader` holds a scanner's logic and renders nothing. You provide the `<video>`, the layout, the center zone and the buttons.

```ts
import { Reader } from "@d4ario0/barcode/browser";
import { ean13Reader, qrReader } from "@d4ario0/barcode/lazy";

const reader = Reader.create(video, {
  readers: [qrReader, ean13Reader],
  onScan: ({ format, value }) => open(value), // duplicates inside 1500 ms are dropped
  region: "center",
  maxSide: 480,
  maxScansPerSecond: 8,
});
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
| `readers` | required | What to read. From `/lazy` they are downloaded only if the native detector lacks a format. From the subpath of their format they are in your bundle |
| `onScan` | none | Called for every accepted code, like a subscriber of `result` |
| `region` | whole frame | `"center"` (a centered square of two thirds of the shorter side) or `{ x, y, width, height }` as fractions of the frame |
| `maxSide` | native size | Shrink the decoded area so its longer side is at most this many pixels |
| `maxScansPerSecond` | none | Limit detections to save battery |
| `duplicateWindowMs` | `1500` | The same value inside this window is reported once; `0` reports every read |
| `pauseWhenHidden` | `true` | Release the camera while the page is hidden and reopen it after |
| `facing`, `deviceId` | `environment` | Camera choice. A stale `deviceId` falls back to `facing`, then to any camera |
| `verifyNative` | `false` | Decode a known QR code with the native detector first and fall back if it cannot read it |
| `detector` | `Scanner.detector(readers)` | Instead of `readers`: a custom `Scanner.Detector`, for example one that reads in a Web Worker |

Notes:

- `start()` and `toggleFlash()` return `AsyncResult`s. `stop()` is safe at any time, including while starting.
- The torch is shown as `available` when the track reports it. Turning it off applies `torch: false` and, if the track still reports the torch lit, closes and reopens the camera. The restart path is covered by tests with mocks; it has not been verified on devices.
- Permission and in-use errors stop at once. They are not retried.

### Detectors

`Scanner.detector(readers, options)` picks the native `BarcodeDetector` when the browser supports the format of every reader. Otherwise it loads the readers and runs them on the main thread, all on the same frame. If the native detector throws "not implemented" or "service unavailable" while scanning, the readers take over for the rest of its life. `Scanner.readerDetector(readers, options)` never uses the native one: it crops and scales on the canvas (`drawImage` with smoothing off) so `getImageData` copies only the region. `Scanner.nativeDetector(formats)` is the native one alone, also for formats without a reader here. `Scanner.watch(video, detector, { maxScansPerSecond, distinct })` and `Scanner.scan(video, detector, { signal })` run any `Detector` over a video; `watch` does not scan while the page is hidden.

Pair them with `Camera` from `@d4ario0/stdx/browser` if you do not use `Reader`.

## Bundle size

Measured with esbuild 0.28.2, minified, platform neutral, `@d4ario0/stdx` bundled in:

| Import | Minified | Gzip |
|---|---|---|
| `Qr`, `svg` | 27.9 KB | 11.4 KB |
| `Qr`, `png` | 28.4 KB | 11.7 KB |
| `Qr`, `terminal` | 13.0 KB | 6.2 KB |
| `Code128`, `svg` | 18.5 KB | 7.1 KB |
| `Ean13`, `svg` (`Ean8` and `UpcA` are the same) | 17.7 KB | 6.7 KB |
| `code128Reader` | 19.0 KB | 8.3 KB |
| `ean13Reader`, `ean8Reader`, `upcAReader`, or all three | 19.1 KB | 8.3 KB |
| `qrReader` | 45.6 KB | 22.1 KB |
| `Reader` from `/browser`, without readers | 19.5 KB | 7.0 KB |
| `Reader` with `qrReader` from `/qr` | 55.9 KB | 26.2 KB |
| `Reader` with `ean13Reader` from `/ean-13` | 29.3 KB | 12.4 KB |
| `Reader` with both from `/lazy`: first download | 22.9 KB | 8.5 KB |
| ... then `qrReader`, only when needed | 33.6 KB | 17.4 KB |
| ... then `ean13Reader`, only when needed | 7.0 KB | 3.8 KB |

Most of a linear reader is `@d4ario0/stdx`, which an app shares between imports; its WebAssembly module is 5.1 KB. The QR module is 24.4 KB. `node test/support/bundle-sizes.ts` prints this table, and `test/bundle.test.ts` fails if a writer ships a reader or a reader ships more than its own module. Import renderers from `/renderer`: through the root's `Renderer` namespace esbuild keeps every member. Rollup and Rolldown are not measured.

## Why not ZXing

A bundler cannot remove unused parts of a WebAssembly file, so a build of ZXing ships every format it reads. Here each format is its own import with its own small module: `qrReader` is 22 KB gzipped and `ean13Reader` 8 KB, against 428 KB for `zxing-wasm/reader` 3.1.9.

ZXing reads more formats and more poor photos: 396 of our 536 difficult QR photos, against 326. Use it for those. [The comparison](https://d4ario0.github.io/d4ario0-tools/barcode/docs/why-our-own-readers) has the rest.

## Where the code comes from

The linear writers and readers are ours, written from ISO/IEC 15417 (Code 128) and 15420 (EAN/UPC). All readers are Rust crates in `pkgs/_wasm-helpers`; `pnpm wasm:build <crate> pkgs/@barcode` (`ean`, `code128` or `qr`) at the repository root rebuilds a module, and `--check` verifies it. The QR encoder and reader are ported from [paulmillr/qr](https://github.com/paulmillr/qr) (commit in `NOTICE`): see `src/_internal/qr/README.md` for the layout, what differs from upstream, and how it is tested.

QR Code is a registered trademark of DENSO WAVE INCORPORATED in Japan and other countries.

## Development

In this directory:

```sh
pnpm -s run typecheck            # src, strict, noUncheckedIndexedAccess
pnpm exec tsc -p tsconfig.test.json
pnpm -s run check:runtime
pnpm -s test
node test/support/bench-qr.ts    # rough speed of encode, svg and reading a 720p frame
```

`pnpm vectors:qr` at the repository root downloads the QR regression corpus (about 210 MB, not committed). Without it the vector tests skip.

## License

[Apache-2.0](./LICENSE). Third-party code keeps its license next to it and is credited in [NOTICE](./NOTICE).
