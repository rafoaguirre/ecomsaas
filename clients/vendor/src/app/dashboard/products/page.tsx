import { redirect } from 'next/navigation';
import { CATALOG_PAGE_SIZE, newestPage, pageWindow } from '@ecomsaas/api-client';
import { ListCell } from '@/components/list-cell';
import Link from 'next/link';
import {
  buttonVariants,
  Pagination,
  pageHref,
  ShadcnBadge,
  ShadcnCard,
  ShadcnCardContent,
  ShadcnCardHeader,
  ShadcnCardTitle,
} from '@ecomsaas/ui/shadcn';
import { createClient } from '@/lib/supabase/server';
import { requireStoreId } from '@/lib/auth';
import { stockSummary, type Inventory } from '@/lib/inventory';
import { DeleteButton } from './delete-button';
import { CatalogThumbnail } from './catalog-thumbnail';

function StockStatus({ availability, inventory }: { availability: string; inventory: Inventory }) {
  const stock = stockSummary(availability, inventory);
  return (
    <>
      <ShadcnBadge
        className="whitespace-nowrap"
        variant={
          stock.availability === 'AVAILABLE'
            ? 'success'
            : stock.availability === 'COMING_SOON'
              ? 'warning'
              : 'danger'
        }
      >
        {stock.availability.replace(/_/g, ' ')}
      </ShadcnBadge>
      <p className="mt-1 text-xs text-gray-600">{stock.label}</p>
    </>
  );
}

type ProductRow = {
  id: string;
  name: string;
  description: string | null;
  images: unknown;
  price_amount: number;
  price_currency: string;
  is_active: boolean;
  availability: string;
  inventory: Inventory;
};

interface PageProps {
  searchParams: Promise<{ offset?: string | string[] }>;
}

export default async function ProductsPage({ searchParams }: PageProps) {
  const storeId = await requireStoreId();
  const supabase = await createClient();

  const page = pageWindow((await searchParams).offset, CATALOG_PAGE_SIZE);
  const query = supabase
    .from('products')
    .select(
      'id, name, description, images, price_amount, price_currency, is_active, availability, inventory'
    )
    .eq('store_id', storeId);
  const { items, hasMore } = await newestPage<ProductRow>(query, page, 'Product list unavailable');
  if (page.offset && !items.length) redirect('/dashboard/products');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-gray-900">Products</h1>
          <p className="text-sm text-gray-500">Manage your product catalog</p>
        </div>
        <Link href="/dashboard/products/new" className={buttonVariants()}>
          <svg
            className="mr-2 h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth="2"
            stroke="currentColor"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
          </svg>
          Add product
        </Link>
      </div>

      {items.length === 0 ? (
        <ShadcnCard>
          <ShadcnCardContent className="flex flex-col items-center justify-center py-16 text-center">
            <div className="mb-4 rounded-full bg-gray-100 p-4">
              <svg
                className="h-8 w-8 text-gray-400"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth="1.5"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="m20.25 7.5-.625 10.632a2.25 2.25 0 0 1-2.247 2.118H6.622a2.25 2.25 0 0 1-2.247-2.118L3.75 7.5m8.25 3v6.75m0 0-3-3m3 3 3-3M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125Z"
                />
              </svg>
            </div>
            <h3 className="text-lg font-semibold text-gray-900">No products yet</h3>
            <p className="mt-1 max-w-sm text-sm text-gray-500">
              Get started by adding your first product to your store.
            </p>
            <Link href="/dashboard/products/new" className={buttonVariants({ className: 'mt-6' })}>
              Add your first product
            </Link>
          </ShadcnCardContent>
        </ShadcnCard>
      ) : (
        <ShadcnCard>
          <ShadcnCardHeader>
            <ShadcnCardTitle className="text-base">
              Products {page.offset + 1}–{page.offset + items.length}
            </ShadcnCardTitle>
          </ShadcnCardHeader>
          <ShadcnCardContent className="p-0">
            <div className="overflow-x-auto" role="region" aria-label="Products" tabIndex={0}>
              <table className="w-full text-sm max-sm:block">
                <thead className="max-sm:sr-only">
                  <tr className="border-b border-gray-200 text-left text-gray-500">
                    <th className="px-6 py-3 font-medium">Product</th>
                    <th className="px-6 py-3 font-medium">Price</th>
                    <th className="px-6 py-3 font-medium">Status</th>
                    <th className="px-6 py-3 font-medium">Availability</th>
                    <th className="px-6 py-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 max-sm:block">
                  {items.map((product) => (
                    <tr
                      key={product.id}
                      className="hover:bg-gray-50 max-sm:grid max-sm:grid-cols-1 max-sm:gap-2 max-sm:p-4"
                    >
                      <ListCell label="Product">
                        <div className="flex items-center gap-3">
                          <CatalogThumbnail images={product.images} />
                          <div className="min-w-0">
                            <p className="font-medium text-gray-900">{product.name}</p>
                            {product.description && (
                              <p className="mt-0.5 line-clamp-1 text-xs text-gray-500">
                                {product.description}
                              </p>
                            )}
                          </div>
                        </div>
                      </ListCell>
                      <ListCell
                        label="Price"
                        className="whitespace-nowrap text-gray-700 tabular-nums"
                      >
                        {(product.price_amount / 100).toLocaleString('en-US', {
                          style: 'currency',
                          currency: product.price_currency || 'USD',
                        })}
                      </ListCell>
                      <ListCell label="Status">
                        <ShadcnBadge
                          className="whitespace-nowrap"
                          variant={product.is_active ? 'success' : 'secondary'}
                        >
                          {product.is_active ? 'Active' : 'Inactive'}
                        </ShadcnBadge>
                      </ListCell>
                      <ListCell label="Availability">
                        <StockStatus
                          availability={product.availability}
                          inventory={product.inventory}
                        />
                      </ListCell>
                      <ListCell className="text-right">
                        <div className="flex items-center justify-end gap-2">
                          <Link
                            href={pageHref(`/dashboard/products/${product.id}`, page.offset)}
                            className={buttonVariants({ variant: 'ghost', size: 'sm' })}
                          >
                            Edit
                          </Link>
                          <DeleteButton productId={product.id} productName={product.name} />
                        </div>
                      </ListCell>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </ShadcnCardContent>
        </ShadcnCard>
      )}
      <Pagination Link={Link} basePath="/dashboard/products" {...page} hasMore={hasMore} />
    </div>
  );
}
