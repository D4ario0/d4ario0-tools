import type { BaseLayoutProps, LayoutTab } from 'fumadocs-ui/layouts/shared';
import { packages } from '../../../shared/packages';
import { appName, withBase } from './shared';

// Same mark as public/favicon.svg: an operation (gray) branching into its Result, Ok (blue) or Err (red).
function Logo() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className="size-5 shrink-0">
      <path d="M16 10L8 18M16 10L24 18" fill="none" stroke="#9CA3AF" strokeWidth="2.5" strokeLinecap="round" />
      <path d="M16 2C19.6 2 20 2.4 20 6C20 9.6 19.6 10 16 10C12.4 10 12 9.6 12 6C12 2.4 12.4 2 16 2Z" fill="#9CA3AF" />
      <path d="M8 18C13.4 18 14 18.6 14 24C14 29.4 13.4 30 8 30C2.6 30 2 29.4 2 24C2 18.6 2.6 18 8 18Z" fill="#3B82F6" />
      <path d="M24 18C29.4 18 30 18.6 30 24C30 29.4 29.4 30 24 30C18.6 30 18 29.4 18 24C18 18.6 18.6 18 24 18Z" fill="#EF4444" />
    </svg>
  );
}

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <>
          <Logo />
          {appName}
        </>
      ),
      url: withBase('/'),
    },
  };
}

/**
 * The package picker at the top of the sidebar. This site's entry points at its own docs, so the
 * picker shows it as selected; the others link to their sites.
 */
export function packageTabs(): LayoutTab[] {
  return packages.map((pkg) => ({
    title: pkg.name,
    description: pkg.description,
    url: pkg.name === appName ? withBase('/docs') : `${pkg.site}docs`,
  }));
}
