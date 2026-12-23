import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ProductDetailPage, { generateMetadata } from '@/app/stores/[slug]/products/[id]/page';
import { publicVisitor } from './portfolio/audience';
import { internal } from './portfolio/gateway';
import { fetchListing } from './api';

vi.mock('server-only', () => ({}));
vi.mock('./portfolio/audience', () => ({ publicVisitor: vi.fn(), requirePrivate: vi.fn() }));
vi.mock('./portfolio/gateway', () => ({ internal: vi.fn() }));
vi.mock('next/navigation', () => ({
  notFound() {
    throw new Error('not found');
  },
}));
vi.mock('next/link', () => ({ default: 'a' }));
vi.mock('@ecomsaas/ui/shadcn', () => ({ ShadcnBadge: 'span' }));
vi.mock('@/components/add-to-cart-button', () => ({
  AddToCartButton: ({ disabled, store }: { disabled: boolean; store: { name: string } }) =>
    React.createElement('button', { disabled }, store.name),
}));
const store = { id: 'shop-id', name: 'Verified Shop', slug: 'coffee', isActive: true };
const product = {
  id: 'item',
  storeId: 'shop-id',
  name: 'Roast',
  availability: 'AVAILABLE',
  tags: [],
  images: [],
  price: { amount: '450', currency: 'CAD' },
};
const props = { params: Promise.resolve({ slug: store.slug, id: product.id }) };
const render = async () => renderToStaticMarkup(await ProductDetailPage(props));
const get = vi.fn();
function backend(shop: unknown, item = product, status = 200) {
  get.mockImplementation(async (url: string) =>
    url.includes('/stores/slug/') ? Response.json(shop, { status }) : Response.json(item)
  );
}
beforeEach(() => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('fetch', get);
  vi.mocked(publicVisitor).mockResolvedValue(false);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('only displays seller identity and product metadata after matching both records', async () => {
  backend(store);
  expect(await generateMetadata(props)).toHaveProperty('title', 'Roast — EcomSaaS');
  expect(await render()).toContain('<button>Verified Shop</button>');
  expect(get).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ cache: 'no-store' })
  );
});
it.each([
  { ...store, id: 'different' },
  { ...store, slug: 'different' },
  { ...store, isActive: false },
])('rejects the wrong or hidden store', async (shop) => {
  backend(shop);
  expect(JSON.stringify(await generateMetadata(props))).not.toContain('Roast');
  await expect(render()).rejects.toThrow('not found');
});
it('does not use a path label or purchase button if the seller lookup fails', async () => {
  backend({}, product, 503);
  const html = await render();
  expect(html).toContain('Try again');
  expect(html).not.toMatch(/<button|Roast|Verified Shop/);
  expect(JSON.stringify(await generateMetadata(props))).not.toContain('Roast');
  backend({}, product, 404);
  await expect(render()).rejects.toThrow('not found');
});
it.each(['PRE_ORDER', 'OUT_OF_STOCK', 'DISCONTINUED', 'COMING_SOON'])(
  'disables purchase of %s items',
  async (availability) => {
    backend(store, { ...product, availability });
    expect(await render()).toContain('<button disabled=""');
  }
);
it('validates guest pairs against the restricted projection without falling back to the private API', async () => {
  vi.mocked(publicVisitor).mockResolvedValue(true);
  const guest = (shop: string) =>
    vi.mocked(internal).mockImplementation(async () =>
      Response.json({
        stores: [{ ...store, id: store.slug }],
        products: [{ ...product, storeId: shop }],
      })
    );
  guest(store.slug);
  expect(await render()).toContain('<button>Verified Shop</button>');
  vi.mocked(internal).mockImplementation(async () =>
    Response.json({ stores: [], products: [{ ...product, storeId: store.slug }] })
  );
  await expect(render()).rejects.toThrow('not found');
  expect(JSON.stringify(await generateMetadata(props))).not.toContain('Roast');
  guest('another-shop');
  await expect(render()).rejects.toThrow('not found');
  vi.mocked(internal).mockRejectedValue(new Error('offline'));
  expect(await render()).toContain('Try again');
  expect(get).not.toHaveBeenCalled();
});
it('does not fetch path-like identifiers', async () => {
  expect(await fetchListing('..', 'item')).toBeNull();
  expect(get).not.toHaveBeenCalled();
});
