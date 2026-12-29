import Image from 'next/image';
import { notFound, redirect } from 'next/navigation';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Pagination, pageHref, ShadcnBadge } from '@ecomsaas/ui/shadcn';
import { fetchStoreBySlug, fetchStoreProducts, ListingNotFound } from '@/lib/api';
import { CatalogUnavailable } from '@/components/catalog-unavailable';
import { STORE_TYPE_LABELS } from '@/lib/constants';
import { formatAddress } from '@/lib/order-utils';
import { ProductCard } from '@/components/product-card';
import { CATALOG_PAGE_SIZE, catalogImage, pageWindow } from '@ecomsaas/api-client';

interface PageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ offset?: string | string[] }>;
}

export async function generateMetadata({ params }: Pick<PageProps, 'params'>): Promise<Metadata> {
  const { slug } = await params;
  try {
    const store = await fetchStoreBySlug(slug);
    return {
      title: `${store.name} — EcomSaaS Marketplace`,
      description: store.description ?? `Shop ${store.name} on EcomSaaS.`,
    };
  } catch (error) {
    return {
      title:
        error instanceof ListingNotFound
          ? 'Store Not Found — EcomSaaS'
          : 'Store Unavailable — EcomSaaS',
    };
  }
}

export default async function StorePage({ params, searchParams }: PageProps) {
  const { slug } = await params;
  const page = pageWindow((await searchParams).offset, CATALOG_PAGE_SIZE);
  const basePath = `/stores/${encodeURIComponent(slug)}`;

  let store;
  let products;
  try {
    store = await fetchStoreBySlug(slug);
    products = await fetchStoreProducts(store.id, { offset: page.offset, limit: page.pageSize });
  } catch (error) {
    if (error instanceof ListingNotFound) notFound();
    return <CatalogUnavailable basePath={basePath} offset={page.offset} />;
  }

  if (page.offset && !products.products.length) redirect(basePath);

  const address = store.address;
  const cover = catalogImage(store.coverImage);
  // Older APIs returned a full address without a publication preference.
  const location =
    address &&
    formatAddress(
      'showFullAddress' in store && store.showFullAddress === true
        ? { ...address }
        : { city: address.city, province: address.province, country: address.country }
    );

  return (
    <>
      {/* Breadcrumb */}
      <div className="border-b border-border bg-white">
        <div className="mx-auto max-w-7xl px-4 py-3 sm:px-6">
          <nav className="flex flex-wrap items-center gap-2 text-sm text-muted">
            <Link href="/" className="hover:text-foreground">
              Marketplace
            </Link>
            <span>/</span>
            <span className="text-foreground">{store.name}</span>
          </nav>
        </div>
      </div>

      {/* Store header */}
      <section className="border-b border-border bg-gradient-to-b from-brand-50/40 to-white">
        <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-8">
          <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:gap-10">
            {cover ? (
              <Image
                {...cover}
                width={576}
                height={320}
                priority
                alt=""
                className="w-full rounded-2xl sm:w-2/5 sm:max-w-md"
              />
            ) : (
              <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-2xl bg-brand-50 text-3xl font-bold text-brand-600">
                {store.name.charAt(0).toUpperCase()}
              </div>
            )}

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="font-display text-2xl font-bold text-foreground sm:text-3xl">
                  {store.name}
                </h1>
                <ShadcnBadge variant="default">
                  {STORE_TYPE_LABELS[store.storeType] ?? store.storeType}
                </ShadcnBadge>
              </div>

              {store.description && (
                <p className="mt-2 max-w-2xl text-muted">{store.description}</p>
              )}

              <div className="mt-3 flex flex-wrap items-center gap-4 text-sm text-muted">
                {location && <span>{location}</span>}
                <span>
                  Joined{' '}
                  {new Date(store.createdAt).toLocaleDateString('en-US', {
                    month: 'long',
                    year: 'numeric',
                  })}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Products */}
      <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="font-display text-xl font-semibold text-foreground">
            Products ({products.totalCount})
          </h2>
        </div>

        {products.products.length > 0 ? (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {products.products.map((product) => (
              <ProductCard
                key={product.id}
                product={product}
                href={pageHref(`${basePath}/products/${product.id}`, page.offset)}
              />
            ))}
          </div>
        ) : (
          <div className="py-20 text-center">
            <p className="text-lg font-medium text-foreground">No products yet</p>
            <p className="mt-1 text-sm text-muted">
              This store hasn&apos;t listed any products yet. Check back soon!
            </p>
          </div>
        )}
        <Pagination
          Link={Link}
          basePath={basePath}
          {...page}
          hasMore={page.offset + page.pageSize < products.totalCount}
        />
      </section>
    </>
  );
}
