import defaultMdxComponents from 'fumadocs-ui/mdx';
import { DocsBody } from 'fumadocs-ui/layouts/docs/page';
import type { MDXComponents } from 'mdx/types';
import * as Twoslash from 'fumadocs-twoslash/ui';
import type { ComponentProps } from 'react';
import { withBase } from '@/lib/shared';
import { TypeTable } from 'fumadocs-ui/components/type-table';
import { Preview } from '@/components/preview';

const DefaultLink = defaultMdxComponents.a;
const DefaultCard = defaultMdxComponents.Card;

// Links written as `/docs/...` in content get the site's base path.
function Link({ href, ...props }: ComponentProps<'a'>) {
  return <DefaultLink {...props} href={href ? withBase(href) : href} />;
}

// Cards take `href` as a prop, so they need the same treatment.
function Card({ href, ...props }: ComponentProps<typeof DefaultCard>) {
  return <DefaultCard {...props} href={href ? withBase(href) : href} />;
}

export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    a: Link,
    Card,
    TypeTable,
    Preview,
    ...Twoslash,
    ...components,
  } satisfies MDXComponents;
}

// for the Fumadocs integration, `wrapper` gives the content its prose styles
export default getMDXComponents({ wrapper: DocsBody });
