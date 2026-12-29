import { createClient } from '@supabase/supabase-js';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import OrdersPage from './orders/page';
import ProductsPage from './products/page';

vi.mock('@/lib/auth', () => ({ requireStoreId: () => 'shop' }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: () =>
    createClient('https://example.test', 'fixture', { global: { fetch: request } }),
}));
vi.mock('./products/delete-button', () => ({ DeleteButton: () => null }));
vi.mock('next/navigation', () => ({
  redirect(path: string) {
    throw new Error('redirect ' + path);
  },
}));

const request = vi.fn<typeof fetch>();
const orders = async (offset?: string) =>
  renderToStaticMarkup(
    await OrdersPage({ searchParams: Promise.resolve({ status: 'PACKED', offset }) })
  );
const products = async (offset?: string) =>
  renderToStaticMarkup(await ProductsPage({ searchParams: Promise.resolve({ offset }) }));

beforeEach(() => vi.stubGlobal('React', React));
afterEach(() => {
  vi.unstubAllGlobals();
  request.mockReset();
});

function query() {
  const url = new URL(String(request.mock.lastCall?.[0]));
  return Object.fromEntries(url.searchParams);
}

it('keeps the seller and status scope, including the 101st order with the same timestamp', async () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({
    id: 'ord-' + (i + 1),
    status: 'PACKED',
    created_at: '2026-03-01T10:00:00Z',
  }));
  request
    .mockResolvedValueOnce(Response.json(rows))
    .mockResolvedValueOnce(Response.json(rows.slice(100)));
  const first = await orders();
  expect(first).toContain('href="/dashboard/orders?status=PACKED&amp;offset=100"');
  expect(first).not.toContain('ord-101');
  const second = await orders('100');
  expect(query()).toMatchObject({
    store_id: 'eq.shop',
    status: 'eq.PACKED',
    order: 'created_at.desc,id.asc',
    offset: '100',
    limit: '101',
  });
  expect(second).toContain('href="/dashboard/orders/ord-101?status=PACKED&amp;offset=100"');
  expect(second).toContain('href="/dashboard/orders?status=PACKED"');
  expect(second).not.toContain('offset=200');
});

it('bounds the seller product query and keeps inactive products available for editing', async () => {
  const rows = Array.from({ length: 21 }, (_, i) => ({
    id: 'item-' + (i + 1),
    name: 'Roast',
    availability: 'AVAILABLE',
    is_active: false,
    price_amount: 200,
  }));
  request
    .mockResolvedValueOnce(Response.json(rows))
    .mockResolvedValueOnce(Response.json(rows.slice(20)));
  const first = await products();
  expect(first).toContain('href="/dashboard/products?offset=20"');
  expect(first).not.toContain('item-21');
  const second = await products('20');
  expect(query()).toMatchObject({
    store_id: 'eq.shop',
    order: 'created_at.desc,id.asc',
    offset: '20',
    limit: '21',
  });
  expect(query()).not.toHaveProperty('is_active');
  expect(second).toContain('href="/dashboard/products/item-21?offset=20"');
  expect(second).toContain('Inactive');
  expect(second).not.toContain('offset=40');
});

it('returns stale links to the first filtered page and still surfaces failed reads', async () => {
  request.mockResolvedValueOnce(Response.json([]));
  await expect(orders('100')).rejects.toThrow('redirect /dashboard/orders?status=PACKED');
  request.mockResolvedValueOnce(Response.json({ code: 'PGRST103' }, { status: 416 }));
  await expect(products('20')).rejects.toThrow('redirect /dashboard/products');
  request.mockResolvedValueOnce(Response.json({ code: '42501' }, { status: 403 }));
  await expect(products('20')).rejects.toThrow('Product list unavailable');
});
