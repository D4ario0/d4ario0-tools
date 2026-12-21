# wasm-helpers

Internal, unpublished Rust crates, each compiled on its own to one small WebAssembly module with
no imports. A package that needs one vendors only that module into `src/_internal/wasm/<name>/`
with `pnpm wasm:build <crate> <package dir>`; loading it brings that one utility and nothing else.

A helper exists only where it beats both TypeScript and the platform's native API, and it holds
only that step. Keep each module as small as possible: under 4 KB, browsers compile it
synchronously on the main thread, so the package's synchronous API can stay synchronous.

| Crate | Used by | What it does |
| --- | --- | --- |
| `pkcs12` (`pkcs12-kdf`) | `@d4ario0/pki` | The RFC 7292 PKCS#12 key derivation (SHA-1, SHA-256) |
