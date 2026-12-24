# wasm-helpers

Internal, unpublished Rust crates, each compiled on its own to one small WebAssembly module with
no imports. A package that needs one vendors only that module into `src/_internal/wasm/<name>/`
with `pnpm wasm:build <crate> <package dir>`; loading it brings that one utility and nothing else.

A helper exists only where it beats both TypeScript and the platform's native API, and it holds
only that step. The barcode readers are the
exception, see below. Keep each module as small as possible: under 4 KB, browsers compile it
synchronously on the main thread, so the package's synchronous API can stay synchronous.

| Crate | Used by | What it does |
| --- | --- | --- |
| `code128` (`code128-reader`) | `@d4ario0/barcode` | Reads Code 128 from pixels, 5.1 KB |
| `ean` (`ean-reader`) | `@d4ario0/barcode` | Reads EAN-13, UPC-A and EAN-8 from pixels, 5.1 KB |
| `qr` (`qr-reader`) | `@d4ario0/barcode` | Reads QR codes from pixels, 24.4 KB. Ported from paulmillr/qr |
| `pkcs12` (`pkcs12-kdf`) | `@d4ario0/pki` | The RFC 7292 PKCS#12 key derivation (SHA-1, SHA-256) |

`shared/` is not a crate. It holds source files that several crates include with `#[path]`:
`pixels.rs` takes an image and keeps its luma, `linear.rs` turns rows into bar widths and accepts a
text once two rows agree. `--check` covers them, so a change there needs a rebuild of every crate
that includes them.

## Barcode readers

A bundler cannot remove unused parts of a WebAssembly file, so there is one crate per format (EAN and
UPC share one) and a page downloads only what it reads. Do not merge them.

Each reader is a whole algorithm instead of one step, so it may be over 4 KB. It loads
asynchronously, has no TypeScript fallback, and fails to load with a typed error where the runtime
does not compile WebAssembly. `binary = true` under `[package.metadata.vendor]` in `Cargo.toml` also
vendors `module.wasm`, which Cloudflare Workers users pass in precompiled.
