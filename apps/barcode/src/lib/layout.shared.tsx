import type { ComponentProps } from 'react';
import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { Popover, PopoverContent, PopoverTrigger } from 'fumadocs-ui/components/ui/popover';
import { type DocsPackage, packages, repository } from '../../../shared/packages';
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

function Icon({ d, className }: { d: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d={d} />
    </svg>
  );
}

// The picker lists released packages (apps/shared/packages.ts). Until this one is, only its own site
// shows it.
const listed: readonly DocsPackage[] = packages.some((pkg) => pkg.name === appName)
  ? packages
  : [...packages, { name: appName, description: 'QR codes and barcodes: write, draw, read, scan', site: withBase('/') }];

const upDown = 'M7 15l5 5 5-5M7 9l5-5 5 5';
const check = 'M20 6L9 17l-5-5';

/**
 * The logo and package name, as a picker of the released packages (apps/shared/packages.ts).
 * Every docs site is its own deploy, so the other entries link to their sites. Fumadocs renders
 * this in the sidebar header and in the mobile top bar, and passes the slot's classes.
 */
function PackagePicker({ className }: ComponentProps<'a'>) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`${appName}, switch package`}
        className={`${className ?? ''} -mx-1.5 rounded-lg px-1.5 py-1 transition-colors hover:bg-fd-accent data-[popup-open]:bg-fd-accent`}
      >
        <Logo />
        <span>{appName}</span>
        <Icon d={upDown} className="size-3.5 shrink-0 text-fd-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-72 flex-col gap-1 p-1">
        {listed.map((pkg) => {
          const current = pkg.name === appName;
          return (
            <a
              key={pkg.name}
              href={current ? withBase('/docs') : `${pkg.site}docs`}
              aria-current={current ? 'page' : undefined}
              className="flex items-start gap-2 rounded-lg p-2 hover:bg-fd-accent hover:text-fd-accent-foreground"
            >
              <div className="flex-1">
                <p className="text-sm font-medium leading-none">{pkg.name}</p>
                <p className="mt-1 text-[0.8125rem] text-fd-muted-foreground">{pkg.description}</p>
              </div>
              <Icon d={check} className={`mt-0.5 size-3.5 shrink-0 text-fd-primary ${current ? '' : 'invisible'}`} />
            </a>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}

export function baseOptions(): BaseLayoutProps {
  return {
    githubUrl: repository,
    nav: {
      title: PackagePicker,
      url: withBase('/docs'),
    },
  };
}
