# QR encoder

Ported from [paulmillr/qr](https://github.com/paulmillr/qr) at commit `0ba1015452f42f9640c70c9fc171940b07902f6b` (v0.7.2). Upstream is MIT OR Apache-2.0; we use it under MIT (`LICENSE` in this folder). Keep the copyright header in every file. Private: nothing outside `@d4ario0/barcode` may import from here; the public API is `src/Qr.ts`.

The reader is a port of the same project's decoder to Rust, in `pkgs/_wasm-helpers/qr`. It contains code derived from ZXing (Apache-2.0).

Upstream is no longer tracked. A fix there has to be ported by hand; compare against the commit above.

## Files

| File | Holds |
|---|---|
| `tables.ts` | Spec tables (ISO/IEC 18004:2024), capacity, format and version bits, mask predicates, popcount |
| `reed-solomon.ts` | GF(256) tables and parity (`rsCached`, `rsEcc`) |
| `segments.ts` | Mode detection, optimal segmentation (`mixed`), data codewords and block interleaving |
| `bitmap.ts` | Packed bit matrix, mask penalty scoring over words, symbol drawing with a per-version cache |
| `encode.ts` | `encodeMatrix`: option checks, cutting text that does not fit, version search, returns the matrix without quiet zone with its version and mask |

The reader, in `pkgs/_wasm-helpers/qr/src`:

| File | Holds |
|---|---|
| `lib.rs` | The exports: `read` makes the mandatory attempts, `retry` one more |
| `detect.rs` | Binarization, finder pattern search over the pyramid, the order of retries |
| `geometry.rs`, `math.rs` | Homographies, and the parts of JavaScript's `Math` it needs, bit for bit as in V8 |
| `scan.rs` | Finder selection, alignment, timing, sampling |
| `symbol.rs` | Format, unmasking, Reed-Solomon |
| `payload.rs` | Data segments: numeric, alphanumeric, byte, ECI |

`src/_internal/readers/qr.ts` holds what needs the host: the clock, the retry count, and `TextDecoder` for the character sets. Rebuild the module with `pnpm wasm:build qr pkgs/@barcode` at the repository root.

## What differs from upstream

- Text that does not fit is cut instead of an error, and `Encoded.text` says what was kept. Wrong options throw a `Panic`.
- Written for `noUncheckedIndexedAccess`. The `!` assertions mark indexed reads that the algorithm guarantees are in range.
- Split into the files above.
- Removed: GIF, terminal ASCII and data-URL output, upstream's SVG output (rendering is `src/Renderer.ts`), and in the reader the `BarcodeDetector` ponyfill, batch and async decoding, planar and YUV input, `nativeLimit` and the debug hooks.
- Options that remain: encoder `ecc`, `encoding`, `version`, `mask`; reader `effort`, `timeLimit`. An `effort` below 1 counts as 1.
- The reader stops at the first code, and does not say why it found none.
- An ECI character set the runtime lacks makes that attempt fail. Text is decoded leniently.

## Tests

The large sets need `pnpm vectors:qr` at the repository root (about 210 MB, pinned to paulmillr/qr-code-vectors `879c6b9d1f446d0cea3a4f908077d87902eea34d`, not committed). Without it they skip.

- `test/qr-vectors.test.ts`: 9,281 python-qrcode encodings match module for module.
- `test/qr-reader.test.ts`, about 95 s: 26 committed BoofCV symbols, 536 BoofCV photos at `effort: Infinity, timeLimit: Infinity`, segments and character sets, malformed and noisy images.

Every photo must equal `test/fixtures/qr-detection-golden.json` exactly: 326 texts and 210 misses, recorded with the TypeScript decoder. Rules for that file:

- Never change it to make a test pass. A diff means the reader changed behavior. Change it only for a deliberate behavior change, and review the diff by photo.
- Feed photos as luminance from the image itself (`decodeJPEGLuma`, `decodePNGLuma` in `test/support/`). Feeding the colors changed five results.
- Keep `effort` and `timeLimit` at `Infinity` in tests. The default limit is time-based and machine-dependent.

Also `test/qr.test.ts` (API, rendering, errors) and `test/scanner.test.ts`.

## Speed

`node test/support/bench-qr.ts` from `pkgs/@barcode`. On the development machine: short URL encode 0.014 ms, 1,000 characters 0.2 ms, version 40 0.44 ms, `svg` 0.04 ms, one 1280x720 frame 1.3 ms with a code and 2.7 ms without. Compare runs on the same machine; a change that moves any of them noticeably needs a reason.

Performance choices worth keeping: word-parallel mask penalty scoring over packed rows (without it large encodes are several times slower), a single-slot per-version cache of the symbol template and mask planes, and in the reader the four-level luma pyramid with lazy binarization.
