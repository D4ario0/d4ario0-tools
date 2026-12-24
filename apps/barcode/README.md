# barcode docs

The docs site of `@d4ario0/barcode`: [Fumadocs](https://fumadocs.dev) on Astro, like `apps/stdx` and `apps/pki`.

```sh
pnpm --filter barcode run reference   # regenerate content/docs/reference from the package source
pnpm --filter barcode run dev
pnpm --filter barcode run build       # also type-checks every `twoslash` sample
```

Guides are written by hand in `content/docs`. Nothing in `content/docs/reference` is.
