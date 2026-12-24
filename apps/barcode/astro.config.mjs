// @ts-check
import { existsSync } from 'node:fs';
import { cp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import fumadocs from '@fumadocs/astro';
import { transformerTwoslash } from 'fumadocs-twoslash';
import { createFileSystemTypesCache } from 'fumadocs-twoslash/cache-fs';
import { rehypeCodeDefaultOptions } from 'fumadocs-core/mdx-plugins';
import { createGenerator, createFileSystemGeneratorCache } from 'fumadocs-typescript';
import { remarkAutoTypeTable } from '@fumadocs/satteri/remark-auto-type-table';

const generator = createGenerator({
  cache: createFileSystemGeneratorCache('.cache/fumadocs-typescript'),
});

// Served from GitHub Pages at https://d4ario0.github.io/d4ario0-tools/barcode/, so there is no root entry
// point: every URL carries the base path, and `/` redirects to the docs.
const base = '/d4ario0-tools/barcode';

/**
 * The Markdown endpoints (`/docs/x.md`, `/llms.txt` pages) are written to `dist/<base>/`, but
 * GitHub Pages already serves `dist/` at `<base>/`. Move them up so the URLs resolve. Links
 * inside them are written as `/docs/...`, so they get the base path too.
 * @type {import('astro').AstroIntegration}
 */
const flattenBase = {
  name: 'flatten-base',
  hooks: {
    'astro:build:done': async ({ dir }) => {
      const root = fileURLToPath(dir);
      const nested = join(root, base);
      if (existsSync(nested)) {
        await cp(nested, root, { recursive: true });
        await rm(join(root, base.split('/')[1]), { recursive: true });
      }
      const link = new RegExp(`\\]\\(/(?!/|${base.slice(1)}/)`, 'g');
      for (const file of await readdir(root, { recursive: true })) {
        if (!file.endsWith('.md') && !file.endsWith('.txt')) continue;
        const path = join(root, file);
        const text = await readFile(path, 'utf8');
        const out = text.replace(link, `](${base}/`);
        if (out !== text) await writeFile(path, out);
      }
    },
  },
};

export default defineConfig({
  site: process.env.SITE_URL || 'https://d4ario0.github.io',
  base,
  integrations: [
    flattenBase,
    fumadocs({
      components: './src/components/mdx.tsx',
      rehypeCodeOptions: {
        transformers: [
          ...(rehypeCodeDefaultOptions.transformers ?? []),
          transformerTwoslash({ typesCache: createFileSystemTypesCache({ dir: '.cache/twoslash' }) }),
        ],
      },
      mdastPlugins: [remarkAutoTypeTable({ generator })],
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
});
