import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ProductDetailPage, { generateMetadata } from '@/app/stores/[slug]/products/[id]/page';
import StorePage, { generateMetadata as storeMetadata } from '@/app/stores/[slug]/page';
import { publicVisitor } from './portfolio/audience';
import { internal } from './portfolio/gateway';
import { fetchListing } from './api';

vi.mock('server-only', () => ({}));
vi.mock('./portfolio/audience', () => ({ publicVisitor: vi.fn(), requirePrivate: vi.fn() }));
vi.mock('./portfolio/gateway', () => ({ internal: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect(path: string) {
    throw new Error('redirect ' + path);
  },
  notFound() {
    throw new Error('not found');
  },
}));
vi.mock('next/link', () => ({ default: 'a' }));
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
const renderStore = async (offset?: string | string[]) =>
  renderToStaticMarkup(await StorePage({ ...props, searchParams: Promise.resolve({ offset }) }));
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

it('shows street and postal code only with an explicit opt-in, including during an API upgrade', async () => {
  const address = {
    street: '12 Sample Lane',
    street2: 'Unit 4',
    city: 'Town',
    province: 'NS',
    postalCode: 'B1A1A1',
    country: 'CA',
  };
  for (const showFullAddress of [undefined, true, false]) {
    get.mockImplementation(async (url: string) =>
      Response.json(
        url.includes('/stores/slug/')
          ? { ...store, address, showFullAddress }
          : { products: [], totalCount: 0 }
      )
    );
    const html = await renderStore();
    if (showFullAddress) expect(html).toContain('12 Sample Lane, Unit 4, Town, NS, B1A1A1, CA');
    else {
      expect(html).toContain('Town, NS, CA');
      expect(html).not.toMatch(/Sample Lane|Unit 4|B1A1A1/);
    }
  }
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
  await expect(
    StorePage({ params: Promise.resolve({ slug: '..' }), searchParams: Promise.resolve({}) })
  ).rejects.toThrow('not found');
  expect(get).not.toHaveBeenCalled();
});

it.each([400, 404])('renders a missing page for absent stores or products (%i)', async (status) => {
  backend({}, product, status);
  await expect(renderStore()).rejects.toThrow('not found');
  expect(await storeMetadata(props)).toHaveProperty('title', 'Store Not Found — EcomSaaS');
  get.mockImplementation(async (url: string) =>
    url.includes('/stores/slug/') ? Response.json(store) : Response.json({}, { status })
  );
  await expect(render()).rejects.toThrow('not found');
  expect(JSON.stringify(await generateMetadata(props))).not.toContain(product.name);
});

it('hides inactive stores in the store page and metadata', async () => {
  backend({ ...store, isActive: false });
  await expect(renderStore()).rejects.toThrow('not found');
  expect(JSON.stringify(await storeMetadata(props))).not.toContain(store.name);
});

it('offers a retry instead of claiming an unavailable store is missing or empty', async () => {
  backend({}, product, 503);
  expect(await storeMetadata(props)).toHaveProperty('title', 'Store Unavailable — EcomSaaS');
  const html = await renderStore();
  expect(html).toContain('href="/stores/coffee"');
  expect(html).toContain('Try again');
  expect(html).not.toMatch(/No products yet|Verified Shop|503/);
  get.mockImplementation(async (url: string) => {
    if (url.includes('/stores/slug/')) return Response.json(store);
    throw new Error('internal details');
  });
  expect(await renderStore()).toContain('Try again');
  expect(await renderStore()).not.toMatch(/No products yet|internal details/);
  expect(await render()).toContain('href="/stores/coffee/products/item"');
  expect(await render()).not.toMatch(/<button|internal details/);
});

it.each([
  { offset: '20', suffix: '?offset=20' },
  { offset: '21', suffix: '' },
  { offset: ['20', '40'], suffix: '' },
])('preserves only valid catalog offsets on retry ($offset)', async ({ offset, suffix }) => {
  backend({}, product, 503);
  expect(await renderStore(offset)).toContain(`href="/stores/coffee${suffix}"`);
  const detail = await ProductDetailPage({ ...props, searchParams: Promise.resolve({ offset }) });
  expect(renderToStaticMarkup(detail)).toContain(`href="/stores/coffee/products/item${suffix}"`);
});

it('shows the empty state only after a successful empty product lookup', async () => {
  get.mockImplementation(async (url: string) =>
    Response.json(url.includes('/stores/slug/') ? store : { products: [], totalCount: 0 })
  );
  expect(await renderStore()).toContain('No products yet');
});

it('pages through a store catalog without dropping the 21st product or losing the store slug', async () => {
  const items = Array.from({ length: 21 }, (_, i) => ({ ...product, id: 'item-' + (i + 1) }));
  get.mockImplementation(async (url: string) => {
    if (url.includes('/stores/slug/')) return Response.json(store);
    const offset = Number(new URL(url).searchParams.get('offset'));
    return Response.json({ products: items.slice(offset, offset + 20), totalCount: items.length });
  });

  const first = await renderStore();
  expect(first).toContain('Products (21)');
  expect(first).toContain('href="/stores/coffee?offset=20"');
  expect(first).not.toContain('item-21');
  const second = await renderStore('20');
  expect(get).toHaveBeenLastCalledWith(
    expect.stringContaining('/stores/shop-id/products?offset=20&limit=20'),
    expect.anything()
  );
  expect(second).toContain('href="/stores/coffee/products/item-21?offset=20"');
  expect(second).toContain('href="/stores/coffee"');
  expect(second).not.toMatch(/item-20|offset=40/);
  await expect(renderStore('40')).rejects.toThrow('redirect /stores/coffee');
  backend(store);
  const detail = await ProductDetailPage({
    ...props,
    searchParams: Promise.resolve({ offset: '20' }),
  });
  expect(renderToStaticMarkup(detail)).toContain('href="/stores/coffee?offset=20"');
});

it('pages the guest catalog only within the public store projection', async () => {
  vi.mocked(publicVisitor).mockResolvedValue(true);
  const items = Array.from({ length: 21 }, (_, i) => ({
    ...product,
    storeId: store.slug,
    id: 'guest-' + (i + 1),
  }));
  vi.mocked(internal).mockImplementation(async () =>
    Response.json({
      stores: [{ ...store, id: store.slug }],
      products: [{ ...product, storeId: 'other-shop', id: 'other-item' }, ...items],
    })
  );
  const second = await renderStore('20');
  expect(second).toContain('guest-21');
  expect(second).not.toMatch(/guest-20|other-item/);
  expect(get).not.toHaveBeenCalled();
});
