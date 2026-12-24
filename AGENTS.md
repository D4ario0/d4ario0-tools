# d4ario-std

Personal standard library, published under the `@d4ario0` scope: `std`, the base toolset, plus specialized libraries that grow on their own release cycles.

| Package | Path | Contract |
| --- | --- | --- |
| `@d4ario0/stdx` | `pkgs/@stdx` | The base toolset. Runs in every JS runtime, no runtime dependencies. |
| `@d4ario0/pki` | `pkgs/@pki` | Certificates, keys, keystores and signatures. Own release cycle. Depends on std only: the noble cryptography libraries are vendored in `pkgs/_internal/noble` (`pnpm vendor:noble`). Has its own docs site in `apps/pki`, separate from std's `apps/stdx`. |
| `@d4ario0/barcode` | `pkgs/@barcode` | QR, Code 128, EAN-13, EAN-8 and UPC-A, one entrypoint per format with its writer and reader; Base45; SVG, PNG and terminal rendering; and the browser `Scanner` and `Reader`. The readers are Rust (`pkgs/_wasm-helpers`). The QR encoder (`src/_internal/qr`) and reader (`pkgs/_wasm-helpers/qr`) are ported from paulmillr/qr (our code, see the README in `src/_internal/qr`). Own release cycle. Depends on std. Docs site in `apps/barcode`. |

`pkgs/_wasm-helpers` is not a package and is never published. It holds standalone Rust crates, each compiled on its own to one small WebAssembly module with no imports and no dependencies (we write the code). A helper exists only for a step where it beats both TypeScript and the platform's native API, and holds only that step. Keep each module under 4 KB so browsers compile it synchronously and synchronous APIs stay synchronous. A package vendors one with `pnpm wasm:build <crate> <package dir>`, which writes `src/_internal/wasm/<crate name>/module.ts` and `VERSION`; `--check` fails if they drift from the source. The package's loader falls back to TypeScript where the runtime refuses to compile it (Cloudflare Workers). Exception: barcode readers are whole algorithms. They load asynchronously, may be over 4 KB, and have no TypeScript fallback: loading returns `Unsupported` where WebAssembly is blocked, and Workers users pass the precompiled `module.wasm` (`binary = true` under `[package.metadata.vendor]` in `Cargo.toml` vendors it). Source files several crates use live in `pkgs/_wasm-helpers/shared/` and are included with `#[path]`; `--check` covers them.

Each package versions independently. A module belongs in std unless it needs runtime dependencies or is a domain that will keep growing (PKI, barcodes); those become their own package, depending on std and nothing else from this repo unless they must.

Unstable modules live under `src/@Unstable/`, imported from `@d4ario0/<pkg>/Unstable`. They are not covered by the package's semver: any release may break them. A module is promoted to the same path without `@Unstable/` or rejected; either way the unstable path is deprecated. Put a module in the package it would graduate to. Today only std has `src/@Unstable/`; a specialized package adds it (and its `exports` entries, mirroring std) with its first unstable module.

## Releases

Packages are Apache-2.0 and released with Changesets; each versions on its own.

- A change that users see needs a changeset: `pnpm changeset`, pick the packages and the bump. Commit the generated `.changeset/*.md` with the change.
- `.github/workflows/release.yml` turns pending changesets into a "Version packages" PR on `main`. Merging it publishes the bumped packages to npm (trusted publishing, provenance), tags them (`@d4ario0/stdx@0.2.0`), creates GitHub Releases and deploys that package's docs site.
- Published packages are compiled: `pnpm build` (`vp pack`, config in each package's `vite.config.ts`) writes `dist/` mirroring `src/`. `exports` points at `src/*.ts` for the workspace; `publishConfig.exports` points at `dist/` and is what npm users get. Add a subpath to both. `pnpm check:packages` packs, installs and imports every published export under plain Node.
- A new package: give it a `pack` block, a `build` script and `publishConfig.exports` like barcode's, add it to `check:packages`, to `apps/shared/packages.ts` (the package picker of the docs sites) and to `docs.yml`, and give it a CI workflow and a docs job in `release.yml`. Files that are not TypeScript (`.wasm`, licenses of ported code) reach `dist/` through `pack.copy`. Its docs repo (`D4ario0/d4ario0-<app>`) has GitHub Pages on `gh-pages` and a deploy key with write access, whose private half is the `<APP>_DOCS_DEPLOY_KEY` secret here. npm accepts a trusted publisher only for a package that exists: `pnpm stage publish` creates it with a `0.0.0-stage` placeholder.

## Modules

- Module files use PascalCase: `Result.ts`, `Http/HttpClient.ts`.
- Every public export is reachable from the package root (`import { HttpClient } from "@d4ario0/stdx"`) and from its subpath (`"@d4ario0/stdx/Http"`). Subpaths only organize code; they never expose something the root doesn't. The exception is a module built around one class (`Cache`, `Cron`, `Deferred`, `Queue`, `Semaphore`, `Graph`, `PriorityQueue`, `Trie`, `BigDecimal`, `Rational`): the root and the folder barrel export the class under the module's name, and its errors, types and function forms are reachable only from the subpath. The other exception is barcode: its root exports the writer classes, `Renderer` and `Base45`, and each reader (`qrReader`, `ean13Reader`, ...) is reachable only from the subpath of its format, so the root never ships one.
- std and pki also have lowercase subpaths next to the PascalCase ones (`@d4ario0/pki/x509`, `/node`), pointing at the same files: `Encoding/Xml.ts` is `/xml`, `PriorityQueue.ts` is `/priority-queue`, `Runtime/Node` is `/node`, `Unstable/Storage` is `/unstable/storage`. Folder names are dropped except `crypto/` (`/crypto/hash`), since `Hash.ts` is `/hash`. They are listed one by one: a new module needs its lowercase entry in both `exports` and `publishConfig.exports` (`pnpm run reference` in `apps/stdx` fails without it). Keep the lowercase entries before the PascalCase ones (editors suggest the first entry that matches) and use no wildcards (editors then suggest paths that do not resolve). The PascalCase entries exist for modules published before the rename; do not add new ones. Code, docs and doc comments use the lowercase paths.
- `src/@Unstable/` mirrors the `src/` layout (modules, `_internal/`, `@Runtime/<Runtime>/`) and is the second exception to root reachability: it is reachable from `@d4ario0/<pkg>/Unstable` and its subpaths, never from the package root. Stable code never imports `src/@Unstable/` or any `@d4ario0/<pkg>/Unstable` subpath (enforced by `check:runtime`). Unstable code imports stable modules by relative path (`../Result.ts`), not the package name.
- An unstable module that wraps a third-party library (today `src/@Unstable/Kysely.ts`) imports it with `import type` only, lists it as an optional peerDependency and a devDependency, and stays out of the `Unstable` barrel: it is reachable only from its own subpath (`@d4ario0/stdx/Unstable/Kysely`), so projects without the library still type-check the barrel. Register it in `integrations` in `apps/stdx/reference.config.mjs`.
- `src/_internal/` is private. Never import it from another package or reference it in docs.
- `src/@Runtime/<Runtime>/` (std, pki, barcode) holds runtime-specific adapters for that package's ports; `src/@Unstable/@Runtime/<Runtime>/` holds them for unstable ports. The `@` on `@Runtime` and `@Unstable` only pins the folder in the file tree; export paths drop it. Each runtime is exported only from `@d4ario0/<pkg>/Runtime/<Runtime>` or `@d4ario0/<pkg>/Unstable/Runtime/<Runtime>` (one entry, no deep paths), never from the root or a folder barrel; this is an exception to root reachability. Rules, enforced by `scripts/check-runtime.sh` (`pnpm run check:runtime` at the root or in a package):
  - Only `@Runtime/Node` folders may import `node:*`, and only `@Runtime/Cloudflare` folders may import `cloudflare:*`.
  - Portable code never imports `@Runtime/` or any `@d4ario0/<pkg>/Runtime/*` or `@d4ario0/<pkg>/Unstable/Runtime/*` subpath.
  - A runtime's adapters never import another runtime's adapters (Node, Browser and Cloudflare stay apart).
  - Adapters may import portable code and the same runtime's adapters from other packages (`@Runtime/Node` may use `@d4ario0/stdx/Runtime/Node`; `@Unstable/@Runtime/Node` may use `../../../@Runtime/Node/`).
  - Node code type-checks under each package's `tsconfig.node.json` (`pnpm run typecheck` runs both configs).
  - Cloudflare adapters take bindings from `env` as arguments, typed with `import type` from `@cloudflare/workers-types` (importable module types, no globals). It is a devDependency and an optional peerDependency, and never a `types` entry in tsconfig, since its globals clash with DOM. Where DOM and workers-types declare the same web global differently (`Blob`, `Headers`), cast once at the binding call with a comment. Adapters type-check under the main tsconfig; add a `tsconfig.cloudflare.json` only when something imports `cloudflare:*`.
  - Durable Object classes we ship use the `fetch` interface, not RPC, so they need no `cloudflare:workers` import; users re-export the class and bind it. Tests load them in miniflare from `test/@Unstable/support/worker.ts`, bundled by esbuild (`test/@Unstable/support/bundle-worker.ts`), since workerd runs JavaScript only.
  - std has Node and Browser folders. pki has only `@Runtime/Node`, barcode only `@Runtime/Browser`. Other runtimes (Cloudflare) get a folder only where they have adapters; today that is std's `src/@Unstable/@Runtime/Cloudflare/`.
- Graduation keeps paths. A module at `src/@Unstable/X.ts` with adapters at `src/@Unstable/@Runtime/<Runtime>/X.ts` moves to `src/X.ts` and `src/@Runtime/<Runtime>/X.ts`, adapters and tests (`test/@Unstable/` to `test/`) included. Relative imports of stable modules drop one `../`; imports between unstable modules stay as they are. Add the module to the package root and its folder barrel, and keep a deprecated re-export at the old `Unstable` path. Moving a module between packages follows the same rule; only the import specifiers between packages change.
- Schema objects (`z.object`, `v.object`, ...) with more than one field put one field per line, in source, tests and doc examples. Same for the routes map of `HttpClient.make`.
- Third-party code lives in `pkgs/_internal/<name>/` with its license, and is credited in the `NOTICE` of each package that uses it. Those packages also copy the license into `dist/` with `pack.copy` (`check:packages` fails without it); a notice that exists only in a source comment goes into `NOTICE`, since the build drops comments. It is not a workspace package: packages import it by relative path and the build copies what they use into `dist/_internal/<name>/`, so never give `src/_internal/` a folder with the same name. Public modules wrap it; consumers never see these paths. Exception: `result-typescript` stays in std's `src/_internal/shims/`, because we edit it and it imports std's `Result` type.

## Dogfood

Packages use std for anything std covers, adapters included: `Utf8`, `Utf16`, `Json`, `Hex`, `Base64`, `Bytes`, `BigInt`, `Crypto.Hash`, `Crypto.SecureRandom`, `Url`, and so on. Do not hand-roll hex loops, `TextEncoder`/`TextDecoder`, `JSON.parse`, `crypto.subtle` calls or `node:crypto` helpers where a std module does the job. If std is missing something an adapter needs, add it to std (or widen a signature, as `Bytes.fromBlob` was) instead of working around it. Exceptions need a reason in a comment (for example Latin-1 decoding of an ASN.1 TeletexString, which std does not cover).

## Barcode package notes

- QR code is ported, not vendored: edit `src/_internal/qr` and `pkgs/_wasm-helpers/qr` freely, but the vector suite (`pnpm vectors:qr`, then `pnpm -s test` in `pkgs/@barcode`) must stay green and `test/fixtures/qr-detection-golden.json` must not be re-recorded to make a change pass. Details in `pkgs/@barcode/src/_internal/qr/README.md`.
- One entrypoint per format (`/qr`, `/code-128`, `/ean-13`, `/ean-8`, `/upc-a`), with the class, its errors and types, and the reader. No PascalCase keys and no wildcards in `exports`. A new format gets its own entrypoint and does not join another format's module; only EAN and UPC share one. `test/bundle.test.ts` checks what each import ships.
- The linear writers (`src/_internal/linear`) and readers (`pkgs/_wasm-helpers/ean`, `code128`) are ours. A false read is worse than a miss: a change to a reader must keep `test/linear-readers.test.ts` free of wrong texts.
- `src/@Runtime/Browser` never imports a reader or an encoder. Callers pass readers. `src/Lazy.ts` (`/lazy`) has the same readers behind a dynamic `import()`. Both it and the format entrypoints take them from `src/_internal/readers/`, one file per reader, so that a lazy chunk never holds an encoder.
- `Qr`, `Code128`, `Ean13`, `Ean8` and `UpcA` are classes with a static `make` and a `render(renderer)` method. Outputs are renderers in `src/Renderer.ts`; add one there, not a method on the classes. Keep readers out of the classes: a static method would put it in every bundle that shows a code.
- `Qr.make` returns the code, not a `Result`: text that does not fit is cut, `text` holds what was kept, and the limits are documented. The linear `make`s return a `Result`, since their digits can be wrong. Encoder and renderer options are written by the caller, so a wrong one throws a `Panic`; text that can come from a user, such as `title`, must never throw.
- A new style option in `svg` needs a test that reads the output back with `qrReader`.
- Exported `Result.fn` constants in packages that ship to browsers carry `/* @__PURE__ */` on both the outer call and the `Result.fn("name")` callee. Without it a bundler keeps the whole module (a whole reader, for one) when only a sibling export is used.

## Fallible vs infallible operations

`Result` is the base type for every operation that can fail in an expected way. Import it from `Result.ts`:

```ts
import { Result, type AsyncResult } from "../Result.ts";
```

Fallible operations (parsing, validation, I/O, network, decoding untrusted input) return `Result<T, E>` or `AsyncResult<T, E>`. They do not throw for expected failures. `E` is a union of tagged errors.

Infallible operations keep the plain contract: take values, return a value. This covers `Str`, `Num`, `Arr`, `Obj` and similar helpers, which mirror `String` and `Number` methods. Do not wrap a function in `Result` just for uniformity. If a helper only fails on caller bugs (broken invariants), it throws `Panic`.

### Classes that hold state

Export stateful types as classes with methods; the module functions delegate to them. A constructor never throws. If construction can fail, make the constructor private and add a static `make` that returns `Result` (`Cache.make`). Use a public constructor only when it cannot fail (`new Deferred()`). A collection built from a list of items uses `of`, like `Array.of` (`Trie.of`), not `make`. A class may have any method that works on its own data; anything that pulls in a separate chunk of code gets its own module (`Decoder` in barcode), because bundlers keep unused methods. `size` is a property; other questions are methods (`isEmpty()`, `isDone()`). Keep methods on the prototype unless callers pass them around detached (`ManualClock`, `LocalAlarm`). A port with several implementations stays an interface that the classes implement (`Clock`, `Alarm`).

### Errors

Errors come from the Data lineage (`Data/TaggedErrors.ts`), in the style of Effect:

```ts
import { TaggedError } from "./Data/TaggedErrors.ts";

export class ParseError extends TaggedError("ParseError")<{ input: string; message: string }> {}
```

- One class per failure variant. `_tag` is the discriminant; handle unions with `error.match({...})`.
- Errors can be yielded: `yield* new ParseError({...})` inside a Result generator returns that failure.
- `Panic` means a defect, not an expected failure. It never appears in a `Result` error type.
- Logging is the exception: logger calls never throw, not even a `Panic`. Failures of sinks and callbacks go through `_internal/log/report.ts`.

### Writing fallible operations: `Result.fn`

Define fallible operations with `Result.fn`. The body is a generator, `yield*` unwraps a `Result` or stops at its failure, and the return type is inferred:

```ts
export const parsePort = Result.fn("parsePort")(function* (text: string) {
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    return yield* new InvalidPort({ input: text, message: `${this.name}: out of range` });
  }
  return n;
}); // (text: string) => Result<number, InvalidPort>

export const loadConfig = Result.fn("loadConfig")(async function* (url: string) {
  const body = yield* fetchText(url);   // AsyncResult<string, HttpError>
  const raw = yield* Json.parse(body);  // Result<unknown, JsonError>
  return yield* Schema.parse(Config, raw);
}); // (url: string) => AsyncResult<Config, HttpError | JsonError | SchemaError | ValidatorError | AsyncSchemaError>
```

- Use `function*` for sync and `async function*` for async. The async form returns `AsyncResult`.
- Pass a name (`Result.fn("Module.op")`) so stack traces and `this.name` are meaningful. A named generator (`Result.fn(function* op() {})`) also works.
- Do not annotate the return type unless it is part of a public contract; let `yield*` infer the error union.
- Use `Result.try` / `Result.wrap` only at the boundary with code that throws (native APIs, third-party libraries), and map the thrown value to a tagged error.
- `Result.gen` is for one-off flows inside a function body. Exported operations use `Result.fn`.

## Temporal

`Temporal.ts` exports the native `globalThis.Temporal` when the runtime has it and falls back to the vendored `temporal-polyfill` otherwise. The fallback logic is in the polyfill's `full` entry. Types always come from the vendored `temporal-spec`.

Update the polyfill with `pnpm vendor:temporal <version>`. Do not edit files under `pkgs/_internal/temporal-polyfill/` by hand.
