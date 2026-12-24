import { createGetUrl } from 'fumadocs-core/source';

export const appName = '@d4ario0/barcode';
// Astro's `base` is "/<repo>" on GitHub Pages and "/" otherwise. Everything that builds a URL
// by hand goes through `withBase`; Astro adds it to its own routes and assets.
export const base = import.meta.env.BASE_URL.replace(/\/$/, '');
export const withBase = (path: string) => (path.startsWith('/') ? base + path : path);
export const docsRoute = withBase('/docs');
export const docsImageRoute = withBase('/og/docs');


const getImageUrl = createGetUrl(docsImageRoute);

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, 'image.webp'];

  return { segments, url: getImageUrl(segments, page.locale) };
}
