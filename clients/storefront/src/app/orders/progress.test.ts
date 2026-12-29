import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CustomerOrderDetailPage from './[id]/page';
import OrderHistoryPage from './(history)/page';
import InvoicePage from './[id]/invoice/page';
import LoadingOrders from './(history)/loading';
import OrdersError from './error';

const order = {
  id: 'order',
  reference_id: 'ORD-001',
  status: 'IN_TRANSIT',
  created_at: '2026-03-01T10:00:00Z',
  updated_at: '2026-03-05T14:00:00Z',
  fulfillment: { carrier: 'Sample Express' },
};
const select = vi.fn().mockReturnThis();
const filter = vi.fn().mockReturnThis();
const orderBy = vi.fn().mockReturnThis();
const range = vi.fn().mockReturnValue({ data: [] });
const seller = {
  name: 'Tea Shop',
  address: {
    street: '12 Sample Lane',
    city: 'Town',
    province: 'NS',
    postalCode: 'B1A1A1',
    country: 'CA',
  },
};
vi.mock('@/lib/cart-provider', () => ({ CartBoundary: () => null }));
vi.mock('./[id]/order-recovery', () => ({ OrderRecovery: () => null }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => ({
    auth: { getUser: () => ({ data: { user: { id: 'buyer' } } }) },
    from: () => ({
      select,
      maybeSingle: () => ({ data: { ...order, buyer_store: seller } }),
      eq: filter,
      order: orderBy,
      range,
    }),
  }),
}));

beforeEach(() => vi.stubGlobal('React', React));
afterEach(() => vi.unstubAllGlobals());

async function detail(status: string, offset?: string) {
  order.status = status;
  return renderToStaticMarkup(
    await CustomerOrderDetailPage({
      params: Promise.resolve({ id: order.id }),
      searchParams: Promise.resolve({ offset }),
    })
  );
}

it('keeps the order-scoped seller address on the buyer invoice and off the detail page', async () => {
  const html = renderToStaticMarkup(
    await InvoicePage({
      params: Promise.resolve({ id: order.id }),
      searchParams: Promise.resolve({ offset: '100' }),
    })
  );
  expect(select).toHaveBeenCalledWith(expect.stringContaining('buyer_store'));
  expect(html).toContain('12 Sample Lane, Town, NS, B1A1A1, CA');
  expect(html).toContain('href="/orders/order?offset=100"');
  expect(await detail('IN_TRANSIT')).not.toContain('12 Sample Lane');
});

it('marks the current shipping step and shows a carrier even without a tracking number', async () => {
  const html = await detail('IN_TRANSIT');
  expect(html.match(/aria-current="step"/g)).toHaveLength(1);
  expect(html).toMatch(/aria-current="step"[^]*?In Transit[^]*?Current/);
  expect(html).toContain('Sample Express');
  expect(html).toContain('provided a tracking number');
});

it('keeps the placement date distinct from later updates', async () => {
  const html = await detail('PLACED');
  expect(html).toContain(order.created_at);
  expect(html).toContain('Last updated');
  expect(html).toContain(order.updated_at);
});

it.each(['CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED'])(
  'does not promise delivery for %s',
  async (status) => {
    const html = await detail(status);
    expect(html).toContain('Placed');
    expect(html).toContain('aria-current="step"');
    expect(html).not.toMatch(/In Transit|Delivered|Completed/);
  }
);

const history = async (offset?: string | string[]) =>
  renderToStaticMarkup(await OrderHistoryPage({ searchParams: Promise.resolve({ offset }) }));

it('distinguishes loading, a failed read and an empty history', async () => {
  expect(renderToStaticMarkup(React.createElement(LoadingOrders))).toContain('role="status"');
  expect(renderToStaticMarkup(React.createElement(OrdersError))).toContain('Try again');
  expect(await history()).toContain('Browse the marketplace');
});

it('keeps the next buyer order out of the first page and makes it reachable on the second', async () => {
  const orders = Array.from({ length: 101 }, (_, i) => ({ ...order, id: 'ord-' + (i + 1) }));
  range.mockReturnValueOnce({ data: orders }).mockReturnValueOnce({ data: orders.slice(100) });
  const first = await history();
  expect(first).toContain('href="/orders?offset=100"');
  expect(first).not.toContain('ord-101');
  const second = await history('100');
  expect(range).toHaveBeenLastCalledWith(100, 200);
  expect(filter).toHaveBeenLastCalledWith('user_id', 'buyer');
  expect(orderBy.mock.calls.slice(-2)).toEqual([['created_at', { ascending: false }], ['id']]);
  expect(second).toContain('href="/orders/ord-101?offset=100"');
  expect(second).toContain('href="/orders"');
  expect(second).not.toContain('offset=200');

  range.mockReturnValueOnce({ data: orders.slice(0, 100) });
  expect(await history()).not.toContain('aria-label="Pagination"');
});

it('links back to the buyer list page after viewing an order or its invoice', async () => {
  const html = await detail('IN_TRANSIT', '100');
  expect(html).toContain('href="/orders?offset=100"');
  expect(html).toContain('href="/orders/order/invoice?offset=100"');
  expect(await detail('IN_TRANSIT', '-100')).toContain('href="/orders"');
});

it('ignores malformed, repeated, unsafe and partial page offsets', async () => {
  for (const offset of ['-100', '1.5', '1e2', '101', '9007199254741000', ['100', '200']]) {
    await history(offset);
    expect(range).toHaveBeenLastCalledWith(0, 100);
  }
});
