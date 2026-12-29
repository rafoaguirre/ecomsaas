import { Suspense } from 'react';
import { fetchStores } from '@/lib/api';
import { StoreCard } from '@/components/store-card';
import { SearchBar } from '@/components/search-bar';
import { StoreTypeFilter } from '@/components/store-type-filter';
import { Pagination } from '@ecomsaas/ui/shadcn';
import { CATALOG_PAGE_SIZE, pageWindow } from '@ecomsaas/api-client';
import Link from 'next/link';

interface PageProps {
  searchParams: Promise<{ q?: string; storeType?: string; offset?: string | string[] }>;
}

export default async function MarketplacePage({ searchParams }: PageProps) {
  const params = await searchParams;
  const q = params.q ?? '';
  const storeType = params.storeType ?? '';
  const page = pageWindow(params.offset, CATALOG_PAGE_SIZE);

  let stores;
  let error: string | null = null;

  try {
    stores = await fetchStores({
      q: q || undefined,
      storeType: storeType || undefined,
      offset: page.offset,
      limit: page.pageSize,
      sortBy: 'createdAt',
      sortDirection: 'desc',
    });
  } catch {
    error = 'We couldn’t load the stores. Refresh the page to try again.';
  }

  return (
    <>
      <section className="border-b border-border bg-[#f5f3ed]">
        <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-10 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:py-14">
          <div>
            <p className="mb-3 text-xs font-bold uppercase tracking-[0.18em] text-[#366259]">
              Marketplace
            </p>
            <h1 className="font-display text-4xl font-bold tracking-tight text-foreground sm:text-5xl">
              Shop independent stores
            </h1>
            <p className="mt-3 text-base text-muted">
              Find a shop, explore its collection and order directly from the seller.
            </p>
          </div>
          <div className="w-full max-w-md lg:w-1/3">
            <Suspense>
              <SearchBar defaultValue={q} basePath="/" />
            </Suspense>
          </div>
        </div>
      </section>

      {/* Filters + Listings */}
      <section className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        {/* Type filter */}
        <div className="mb-5">
          <Suspense>
            <StoreTypeFilter activeType={storeType} basePath="/" />
          </Suspense>
        </div>

        {/* Error state */}
        {error && (
          <div className="rounded-[--radius-md] border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            {error}
          </div>
        )}

        {/* Results */}
        {stores && (
          <>
            <div className="mb-4 flex items-center justify-between">
              <p data-store-count={stores.totalCount} className="text-sm text-muted">
                {stores.totalCount} {stores.totalCount === 1 ? 'store' : 'stores'} found
                {q && (
                  <>
                    {' '}
                    for &ldquo;<span className="font-medium text-foreground">{q}</span>&rdquo;
                  </>
                )}
              </p>
            </div>

            {stores.stores.length > 0 ? (
              <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                {stores.stores.map((store) => (
                  <StoreCard key={store.id} store={store} />
                ))}
              </div>
            ) : (
              <div className="py-20 text-center">
                <p className="text-lg font-medium text-foreground">No stores found</p>
                <p className="mt-1 text-sm text-muted">
                  {q ? 'Try a different search term.' : 'Check back soon for new stores.'}
                </p>
              </div>
            )}

            <Pagination
              basePath="/"
              Link={Link}
              filters={{ q, storeType }}
              {...page}
              hasMore={stores.hasMore}
            />
          </>
        )}
      </section>
    </>
  );
}
