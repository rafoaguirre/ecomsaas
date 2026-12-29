import type { ComponentType, ReactNode } from 'react';
import { buttonVariants } from './button';

interface PaginationProps {
  Link: ComponentType<{ href: string; className: string; children: ReactNode }>;
  basePath: string;
  filters?: Record<string, string>;
  offset: number;
  pageSize: number;
  hasMore: boolean;
}

export function pageHref(basePath: string, offset: number, filters?: Record<string, string>) {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(filters ?? {})) {
    if (value) query.set(name, value);
  }
  if (offset > 0) query.set('offset', String(offset));
  return query.size ? basePath + '?' + query : basePath;
}

export function Pagination({
  Link,
  basePath,
  filters,
  offset,
  pageSize,
  hasMore,
}: PaginationProps) {
  if (!hasMore && offset === 0) return null;

  const className = buttonVariants({ variant: 'ghost', className: 'bg-white' });
  return (
    <nav aria-label="Pagination" className="mt-10 flex items-center justify-center gap-4">
      {offset > 0 && (
        <Link href={pageHref(basePath, offset - pageSize, filters)} className={className}>
          &larr; Previous
        </Link>
      )}
      {hasMore && (
        <Link href={pageHref(basePath, offset + pageSize, filters)} className={className}>
          Next &rarr;
        </Link>
      )}
    </nav>
  );
}
