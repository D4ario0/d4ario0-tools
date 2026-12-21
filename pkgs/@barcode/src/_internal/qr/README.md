# QR encoder and decoder

Ported from [paulmillr/qr](https://github.com/paulmillr/qr) at commit `0ba1015452f42f9640c70c9fc171940b07902f6b` (v0.7.2). Upstream is MIT OR Apache-2.0; we use it under MIT (`LICENSE` in this folder). The decoder contains code derived from ZXing (Apache-2.0). Keep the copyright header in every file. Private: nothing outside `@d4ario0/barcode` may import from here; the public API is `src/Qr.ts`.

Upstream is no longer tracked. A fix there has to be ported by hand; compare against the commit above.

## Files

| File | Holds |
|---|---|
| `tables.ts` | Spec tables (ISO/IEC 18004:2024), capacity, format and version bits, mask predicates, popcount |
| `reed-solomon.ts` | GF(256) tables, `mul`, `inv`, encoder parity (`rsCached`, `rsEcc`) |
| `segments.ts` | Mode detection, optimal segmentation (`mixed`), data codewords and block interleaving |
| `bitmap.ts` | Packed bit matrix, mask penalty scoring over words, symbol drawing with a per-version cache |
| `encode.ts` | `encodeMatrix`: option checks, version search, returns the matrix without quiet zone |
| `errors.ts` | `DataTooLong`, `InvalidInput`, `NotFound`, `InvalidImage`; `Qr.ts` re-exports them |
| `image.ts` | Option and image checks, RGB/RGBA to luma |
| `geometry.ts` | Quads, homographies, size arithmetic |
| `detect.ts` | Binarization (adaptive threshold blocks), finder pattern search over the pyramid |
| `payload.ts` | Data segment parsing: numeric, alphanumeric, byte, ECI |
| `decode.ts` | `QRScanner` (sampling, alignment, timing, Reed-Solomon, retry search) and `decodeQR` |

A planned 1D barcode reader can reuse `reed-solomon.ts`, `image.ts` and the binarization in `detect.ts`. Finder detection is QR-specific.

## What differs from upstream

- Written for `noUncheckedIndexedAccess`. About 720 `!` assertions mark indexed reads that the algorithm guarantees are in range. They are type-only; a wrong one would surface as `undefined` arithmetic, so keep the vector suite green when editing.
- Split into the files above. Upstream has two.
- Removed: GIF, terminal ASCII and data-URL output, upstream's SVG output (rendering is `src/_internal/symbol.ts`), the `BarcodeDetector` ponyfill, `decodeQRBatch` and the async decode path, `processImage`, planar and YUV input formats, `nativeLimit`, `stride`, `textDecoder`, the debug hooks (`pointsOnDetect`, `imageOnResult`, `imageOnBitmap`) and the cooperative scan generator. Data Matrix is gone with the ponyfill's format list.
- Options that remain: encoder `ecc`, `encoding`, `version`, `mask`; decoder `effort`, `timeLimit`. Input to the decoder is RGB or RGBA, told apart by data length.
- The encoder uses `Utf8.encode` from `@d4ario0/stdx`. The ECI decoder keeps native `TextDecoder` (legacy encodings `@d4ario0/stdx` does not cover; it must decode leniently). An ECI label the runtime lacks fails that decode.

## Errors

| Kind | Where | Handling |
|---|---|---|
| Expected, from callers | bad option, text not in the forced mode, text too long, malformed image or options | Tagged errors returned as `Result` (`InvalidInput`, `DataTooLong`, `InvalidImage`) |
| Expected, from the data | no code found, code unreadable | `NotFound`. `FAIL.*` values in the decoder are returned, never thrown |
| Control flow | `FinderOverflow` in `detect.ts`: more finder candidates than 7x7 cells | Thrown inside the scan, caught in `decodeQR`, reported as `NotFound` |
| Defects | capacity overflow after the version was chosen (`segments.ts`), byte segment without a text decoder, `decode` before `addImage` | `Panic` |

## Tests

Tests live in `test/`. The vector suite needs `pnpm vectors:qr` at the repository root (about 210 MB, pinned to paulmillr/qr-code-vectors `879c6b9d1f446d0cea3a4f908077d87902eea34d`, not committed). `test/qr-vectors.test.ts` (46 tests, about 55 s):

- 26 committed BoofCV PNGs in `test/fixtures/qr-decoding/` decode to their `.txt` payloads (CRLF normalized, one trailing newline dropped);
- 9,281 python-qrcode encodings match module for module;
- 536 BoofCV photos at `effort: Infinity, timeLimit: Infinity`. The photos listed in `test/fixtures/qr-detection-expected.json` (326, upstream's table) must decode to that text. The rest must decode to nothing. Every result must equal `test/fixtures/qr-detection-golden.json` exactly.

Rules for the golden file:

- Feed photos as luminance from the image itself (`decodeJPEGLuma`, `decodePNGLuma` in `test/support/`, expanded to gray RGBA). Feeding RGBA changed five results.
- Never re-record it (`RECORD_QR_GOLDEN=1`) to make a change pass. A diff means the decoder changed behaviour. Re-record only for a deliberate behaviour change, and review the diff by photo.
- Keep `effort` and `timeLimit` at `Infinity` in tests. The default limit is time-based and machine-dependent.

Also `test/qr-barcode.test.ts` (API, rendering, errors), `test/scanner.test.ts`, `test/reader.test.ts` and `test/base45.test.ts`.

## Speed

`node test/support/bench-qr.ts` from `pkgs/@barcode`. On the development machine after the port: short URL encode about 0.013 ms, 1,000 characters about 0.19 ms, version 40 about 0.45 ms, `toSvg` about 0.035 ms, one 1280x720 frame about 2.1 ms (upstream claims about 2.4 ms). Compare runs on the same machine; a change that moves any of them noticeably needs a reason.

Performance choices worth keeping: word-parallel mask penalty scoring over packed rows (without it large encodes are several times slower), a single-slot per-version cache of the symbol template and mask planes, and the four-level luma pyramid with lazy binarization in the decoder.
