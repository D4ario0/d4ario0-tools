// The released @d4ario0 packages, listed in the package picker at the top of every docs site's
// sidebar. Each site is its own deploy (one GitHub Pages repo per package, see
// .github/workflows/docs.yml), so the picker links between sites. Add a package here when it is
// first released; barcode is still an experiment.
//
// Data only, no imports: both apps import this file from outside their own folder.

export interface DocsPackage {
  /** npm name, also the docs app's `appName`. */
  readonly name: string;
  /** One line, shown under the name in the picker. */
  readonly description: string;
  /** The deployed site, with a trailing slash. */
  readonly site: string;
}

export const packages: readonly DocsPackage[] = [
  {
    name: "@d4ario0/stdx",
    description: "Result, typed errors and the standard toolset",
    site: "https://d4ario0.github.io/d4ario0-stdx/",
  },
  {
    name: "@d4ario0/pki",
    description: "Certificates, keys, keystores and signatures",
    site: "https://d4ario0.github.io/d4ario0-pki/",
  },
];
