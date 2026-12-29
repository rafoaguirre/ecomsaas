import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { ProductImage } from '@/components/product-image';
import Link from 'next/link';
import { pageHref, ShadcnBadge } from '@ecomsaas/ui/shadcn';
import { fetchListing } from '@/lib/api';
import { AVAILABILITY } from '@/lib/constants';
import { formatPrice } from '@/lib/formatting';
import { CATALOG_PAGE_SIZE, pageWindow, productImage } from '@ecomsaas/api-client';
import { AddToCartButton } from '@/components/add-to-cart-button';
import { CatalogUnavailable } from '@/components/catalog-unavailable';

interface PageProps {
  params: Promise<{ slug: string; id: string }>;
  searchParams?: Promise<{ offset?: string | string[] }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug, id } = await params;
  try {
    const listing = await fetchListing(slug, id);
    if (!listing) return { title: 'Product Not Found — EcomSaaS' };
    const { product } = listing;
    return {
      title: `${product.name} — EcomSaaS`,
      description: product.description ?? `Buy ${product.name} on EcomSaaS.`,
    };
  } catch {
    return { title: 'Product Unavailable — EcomSaaS' };
  }
}

export default async function ProductDetailPage({ params, searchParams }: PageProps) {
  const { slug, id } = await params;
  const page = pageWindow((await searchParams)?.offset, CATALOG_PAGE_SIZE);
  const basePath = `/stores/${encodeURIComponent(slug)}`;
  const storeHref = pageHref(basePath, page.offset);

  let listing;
  try {
    listing = await fetchListing(slug, id);
  } catch {
    return <CatalogUnavailable basePath={basePath} offset={page.offset} id={id} />;
  }
  if (!listing) notFound();
  const { store, product } = listing;

  const availability = AVAILABILITY[product.availability] ?? {
    label: product.availability,
    variant: 'secondary' as const,
    canBuy: false,
  };
  const image = productImage(product.images);
  const hasComparePrice =
    product.compareAtPrice && Number(product.compareAtPrice.amount) > Number(product.price.amount);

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
            <Link href={storeHref} className="hover:text-foreground">
              {store.name}
            </Link>
            <span>/</span>
            <span className="text-foreground line-clamp-1">{product.name}</span>
          </nav>
        </div>
      </div>

      {/* Product detail */}
      <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-2">
          {/* Image */}
          <div className="relative flex aspect-square items-center justify-center overflow-hidden rounded-2xl border border-border bg-neutral-50">
            <ProductImage
              image={image}
              alt={image?.alt ?? product.name}
              sizes="(max-width: 1024px) 100vw, 50vw"
              className="object-contain"
            />
          </div>

          {/* Info */}
          <div>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <h1 className="font-display text-2xl font-bold text-foreground sm:text-3xl">
                {product.name}
              </h1>
              <ShadcnBadge variant={availability.variant}>{availability.label}</ShadcnBadge>
            </div>

            {/* Price */}
            <div className="mt-4 flex items-baseline gap-3">
              <span className="text-3xl font-bold text-foreground">
                {formatPrice(product.price)}
              </span>
              {hasComparePrice && product.compareAtPrice && (
                <span className="text-lg text-muted line-through">
                  {formatPrice(product.compareAtPrice)}
                </span>
              )}
            </div>

            {/* Description */}
            {product.description && (
              <div className="mt-6 border-t border-border pt-6">
                <h2 className="text-sm font-semibold text-foreground">Description</h2>
                <p className="mt-2 whitespace-pre-line text-muted">{product.description}</p>
              </div>
            )}

            {/* Add to cart */}
            <div className="mt-8">
              <AddToCartButton
                product={{
                  id: product.id,
                  name: product.name,
                  slug: product.slug,
                  price: product.price,
                  image: image?.src,
                }}
                store={{
                  id: store.id,
                  name: store.name,
                  slug,
                }}
                disabled={!availability.canBuy}
                disabledLabel={availability.label}
              />
              {!availability.canBuy && (
                <p className="mt-2 text-sm text-muted">
                  This product is currently not available for purchase.
                </p>
              )}
            </div>

            {/* Tags */}
            {product.tags.length > 0 && (
              <div className="mt-6 border-t border-border pt-6">
                <h2 className="text-sm font-semibold text-foreground">Tags</h2>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {product.tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-full border border-border bg-neutral-50 px-2.5 py-0.5 text-xs text-muted"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Store info */}

            <div className="mt-6 rounded-[--radius-md] border border-border bg-neutral-50 p-4">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-100 text-sm font-bold text-brand-600">
                  {store.name.charAt(0).toUpperCase()}
                </div>
                <div>
                  <Link
                    href={storeHref}
                    className="text-sm font-semibold text-foreground hover:text-brand-600"
                  >
                    {store.name}
                  </Link>
                  {/* <p className="text-xs text-muted">by {store.vendorName}</p> */}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
