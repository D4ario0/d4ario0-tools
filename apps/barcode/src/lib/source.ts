import { getCollection } from 'astro:content';
import { llms, loader } from 'fumadocs-core/source';
import { toFumadocsSource } from '@fumadocs/astro/source';
import { docsRoute } from './shared';

export const source = loader(
  toFumadocsSource(await getCollection('docs'), await getCollection('meta')),
  {
    baseUrl: docsRoute,
    plugins: [
      {
        name: 'home-entry',
        // The sidebar lists the start page as "Home". Its title stays the page heading; the
        // package name is already in the header, where it opens the package picker.
        transformPageTree: {
          file: (node) => (node.url === docsRoute ? { ...node, name: 'Home' } : node),
        },
      },
    ],
  },
);

export const docsLlms = llms(source, {
  renderPage: async (page) => `# ${page.data.title} (${page.url})

${await page.data.getText('processed')}`,
});
