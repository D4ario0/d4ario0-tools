import { Code128, Ean13, Ean8, Qr, UpcA } from '@d4ario0/barcode';
import { svg, type SvgOptions } from '@d4ario0/barcode/renderer';

const writers = { Code128, Ean13, Ean8, UpcA };

export interface PreviewProps extends SvgOptions {
  format: 'Qr' | keyof typeof writers;
  text: string;
  caption?: string;
}

/**
 * A code drawn by the package while the site builds. A code that cannot be made fails the build. Import it in
 * the page: components in mdx.tsx are hydrated, which would ship the package to every page.
 */
export function Preview({ format, text, caption, ...options }: PreviewProps) {
  const renderer = svg({ title: caption ?? text, ...options });
  const image = format === 'Qr'
    ? Qr.make(text, options.dots ? { recovery: 'Q' } : {}).render(renderer)
    : writers[format].make(text).getOrThrow().render(renderer);
  return (
    <figure className="not-prose my-4 inline-flex flex-col items-center gap-2 pe-4">
      <div className="overflow-hidden rounded-lg border" dangerouslySetInnerHTML={{ __html: image }} />
      {caption && <figcaption className="text-sm text-fd-muted-foreground">{caption}</figcaption>}
    </figure>
  );
}
