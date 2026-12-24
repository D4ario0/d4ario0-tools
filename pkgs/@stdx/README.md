# @d4ario0/stdx

The d4ario0 standard library: `Result`-based error handling, data types, encodings, Web Crypto, HTTP, logging, async primitives and Temporal date-time helpers. No runtime dependencies.

```ts
import { Result, Json, Temporal } from "@d4ario0/stdx";

const parsed = Json.parse('{"at":"2026-12-01T09:30:00Z"}'); // Result<unknown, JsonError>
const instant = Temporal.Instant.from("2026-12-01T09:30:00Z");
```

Or import one module from its subpath:

```ts
import { err, ok } from "@d4ario0/stdx/result";
import { Element } from "@d4ario0/stdx/xml";
```

Every portable, stable export is available from the root. Subpaths are the module name in lowercase (`/priority-queue`, `/crypto/hash`); the original PascalCase paths (`/PriorityQueue`, `/Crypto/Hash`) still work. Runtime-specific adapters live in `@d4ario0/stdx/node` and `@d4ario0/stdx/browser`, and modules that may still change in `@d4ario0/stdx/unstable`. Neither is exported from the root.

## Runtime support

| Runtime | Supported | Temporal |
| --- | --- | --- |
| Node.js | 22 and later | Native where Node ships it (Node 26 does), polyfilled before that |
| Cloudflare Workers | Compatibility date `2026-12-01` or later recommended | Native from `2026-12-01` (or with the `temporal` flag); earlier dates fall back to the polyfill |
| Chrome / Edge | 122 and later | Native from 144 |
| Firefox | 131 and later | Native from 139 |
| Safari, iOS Safari | 18.4 and later | Native from Safari 27.3; polyfilled on iOS Safari |
| Deno | 1.39 and later (not tested) | Native where Deno ships it |

The minimum versions come from the newest built-ins std calls without a fallback: iterator helpers (`Iterator.from`, `.take`, `.map`), `Object.groupBy`, `String.prototype.isWellFormed` and `AbortSignal.any`. Base64 and hex use the native `Uint8Array` methods when present and fall back otherwise.

The test suite runs on Node 26 and Node 22, and in workerd (through miniflare) on compatibility dates `2026-12-01` and `2025-01-01`. Browser and Deno minimums come from MDN's compatibility data and are not exercised in CI.

### Temporal

`Temporal` from this package is the runtime's own `globalThis.Temporal` when it exists, and the bundled [temporal-polyfill](https://github.com/fullcalendar/temporal-polyfill) otherwise. Your code imports the same `Temporal` everywhere and gets native behavior wherever the runtime provides it.

The choice happens at runtime, so bundles always include the polyfill (about 250 KB unminified) even on targets that never use it. A build-time switch is not safe: Cloudflare Workers enables native Temporal per compatibility date, not per runtime version, so the bundler cannot know whether a Worker has it.

## License

[Apache-2.0](./LICENSE). Third-party code is vendored under `src/_internal/shims/` and the repo's `pkgs/_internal/` with its license and credited in [NOTICE](./NOTICE).
