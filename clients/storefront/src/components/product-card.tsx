import { ProductImage } from '@/components/product-image';
import Link from 'next/link';
import type { CatalogProduct } from '@ecomsaas/contracts';
import { ShadcnBadge } from '@ecomsaas/ui/shadcn';
import { AVAILABILITY } from '@/lib/constants';
import { formatPrice } from '@/lib/formatting';
import { productImage } from '@ecomsaas/api-client';

export function ProductCard({
  product,
  storeSlug,
}: {
  product: CatalogProduct;
  storeSlug: string;
}) {
  const availability = AVAILABILITY[product.availability] ?? {
    label: product.availability,
    variant: 'secondary' as const,
  };
  const image = productImage(product.images);

  return (
    <Link
      href={`/stores/${storeSlug}/products/${product.id}`}
      className="group block overflow-hidden rounded-2xl border border-border bg-white shadow-sm transition-all hover:shadow-md hover:border-brand-200"
    >
      {/* Image / placeholder */}
      <div className="relative flex aspect-[5/4] items-center justify-center rounded-t-[--radius-md] bg-neutral-50">
        <ProductImage
          image={image}
          alt={image?.alt ?? product.name}
          sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 400px"
          className="rounded-t-[--radius-md] object-cover"
        />
      </div>

      <div className="p-4">
        <h3 className="font-medium text-foreground group-hover:text-brand-600 transition-colors line-clamp-1">
          {product.name}
        </h3>

        <div className="mt-2 flex items-center justify-between">
          <span className="text-base font-semibold text-foreground">
            {formatPrice(product.price)}
          </span>
          <ShadcnBadge variant={availability.variant} className="text-[11px]">
            {availability.label}
          </ShadcnBadge>
        </div>

        {product.tags.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {product.tags.slice(0, 3).map((tag) => (
              <span
                key={tag}
                className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] text-muted"
              >
                {tag}
              </span>
            ))}
          </div>
        )}
      </div>
    </Link>
  );
}
