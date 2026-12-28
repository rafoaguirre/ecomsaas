import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CustomerOrderDetailPage from './[id]/page';
import OrderHistoryPage from './page';
import LoadingOrders from './loading';
import OrdersError from './error';

const order = {
  id: 'order',
  reference_id: 'ORD-001',
  status: 'IN_TRANSIT',
  created_at: '2026-03-01T10:00:00Z',
  updated_at: '2026-03-05T14:00:00Z',
  fulfillment: { carrier: 'Sample Express' },
};
vi.mock('@/lib/order-query', () => ({
  customerOrder: () => ({ order, store: { name: 'Tea Shop' }, user: { id: 'buyer' } }),
}));
vi.mock('@/lib/cart-provider', () => ({ CartBoundary: () => null }));
vi.mock('./[id]/order-recovery', () => ({ OrderRecovery: () => null }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => ({
    auth: { getUser: () => ({ data: { user: { id: 'buyer' } } }) },
    from: () => ({
      select() {
        return this;
      },
      eq() {
        return this;
      },
      order() {
        return this;
      },
      limit() {
        return { data: [] };
      },
    }),
  }),
}));

beforeEach(() => vi.stubGlobal('React', React));
afterEach(() => vi.unstubAllGlobals());

async function detail(status: string) {
  order.status = status;
  return renderToStaticMarkup(
    await CustomerOrderDetailPage({ params: Promise.resolve({ id: order.id }) })
  );
}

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

it('distinguishes loading, a failed read and an empty history', async () => {
  expect(renderToStaticMarkup(React.createElement(LoadingOrders))).toContain('role="status"');
  expect(renderToStaticMarkup(React.createElement(OrdersError))).toContain('Try again');
  expect(renderToStaticMarkup(await OrderHistoryPage())).toContain('Browse the marketplace');
});
