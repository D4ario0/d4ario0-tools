// The released @d4ario0 packages, listed in the package picker at the top of every docs site's
// sidebar. Each site is its own deploy (stdx and pki to a GitHub Pages repo each,
// see .github/workflows/docs.yml; barcode to this repo's Pages, see docs-barcode.yml), so the picker links between sites. Add a package here when it is
// first released.
//
// Data only, no imports: every app imports this file from outside its own folder.

/** The repository of every package, behind the GitHub icon of every site. */
export const repository = "https://github.com/D4ario0/d4ario0-tools";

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
  {
    name: "@d4ario0/barcode",
    description: "QR codes and barcodes: write, draw, read, scan",
    site: "https://d4ario0.github.io/d4ario0-tools/barcode/",
  },
];
