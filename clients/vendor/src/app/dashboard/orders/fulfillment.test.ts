import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { serverApi } from '@/lib/server-api-client';
import OrderDetailPage from './[id]/page';
import PackingSlipPage from './[id]/packing-slip/page';
import { updateOrderStatus } from './actions';
import OrdersPage from './page';

const order = {
  id: 'order',
  reference_id: 'ORD-001',
  status: 'PACKED',
  created_at: '2026-03-01T10:00:00Z',
  updated_at: '2026-03-05T14:00:00Z',
  payment: { method: 'STRIPE', status: 'PAID' },
};
vi.mock('@/lib/order-query', () => ({
  packingSlip: () => ({ order, fulfillment: { recipientName: 'Test Buyer' } }),
  vendorOrder: () => ({ order, fulfillment: { recipientName: 'Test Buyer' } }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth', () => ({
  getStoreIdForAction: () => ({ storeId: 'shop' }),
  requireStoreId: () => 'shop',
}));
vi.mock('@/lib/server-api-client', () => ({ serverApi: { put: vi.fn() } }));
const filter = vi.fn().mockReturnThis();
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => ({
    from: () => ({
      select() {
        return this;
      },
      eq: filter,
      order() {
        return this;
      },
      range() {
        return this;
      },
      data: [],
    }),
  }),
}));

beforeEach(() => vi.stubGlobal('React', React));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function detail(status: string, payment = 'PAID', method = 'STRIPE') {
  order.status = status;
  order.payment = { status: payment, method };
  return renderToStaticMarkup(
    await OrderDetailPage({
      params: Promise.resolve({ id: order.id }),
      searchParams: Promise.resolve({}),
    })
  );
}

it('returns from order details and printing to the filtered page, ignoring invalid parameters', async () => {
  const params = Promise.resolve({ id: order.id });
  const searchParams = Promise.resolve({ status: 'PACKED', offset: '100' });
  order.status = 'COMPLETED';
  const html = renderToStaticMarkup(await OrderDetailPage({ params, searchParams }));
  expect(html).toContain('href="/dashboard/orders?status=PACKED&amp;offset=100"');
  expect(html).toContain(
    'href="/dashboard/orders/order/packing-slip?status=PACKED&amp;offset=100"'
  );
  const slip = renderToStaticMarkup(await PackingSlipPage({ params, searchParams }));
  expect(slip).toContain('href="/dashboard/orders/order?status=PACKED&amp;offset=100"');
  const invalid = Promise.resolve({ status: 'unknown', offset: ['100', '200'] });
  expect(renderToStaticMarkup(await OrderDetailPage({ params, searchParams: invalid }))).toContain(
    'href="/dashboard/orders"'
  );
});

it('offers the permitted next step, including cash confirmation, and explains completion', async () => {
  expect(await detail('PLACED', 'PENDING', 'CASH')).toContain('Confirm Order');
  expect(await detail('CONFIRMED')).toContain('Start Processing');
  expect(await detail('PROCESSING')).toContain('Mark Packed');
  expect(await detail('PACKED')).toContain('Ship Order');
  expect(await detail('IN_TRANSIT')).toContain('Mark Delivered');
  expect(await detail('DELIVERED')).toContain('Complete Order');
  expect(await detail('COMPLETED')).toContain('Fulfillment is complete');
});

it.each([
  ['PACKED', 'REVIEW_REQUIRED'],
  ['PLACED', 'PENDING'],
  ['CANCELLED', 'CANCELLED'],
  ['REFUNDED', 'REFUNDED'],
  ['PARTIALLY_REFUNDED', 'PAID'],
])('withholds shipping actions for %s / %s', async (status, payment) => {
  const html = await detail(status, payment);
  expect(html).toMatch(/Fulfillment is (closed|on hold)/);
  expect(html).not.toMatch(/Ship Order|Confirm Order|Print Packing Slip/);
});

it('refreshes the detail and order list only after shipment is confirmed', async () => {
  const form = new FormData();
  form.set('orderId', order.id);
  form.set('status', 'IN_TRANSIT');
  form.set('trackingNumber', ' 0012 ');
  form.set('carrier', '  ');
  vi.mocked(serverApi.put).mockRejectedValueOnce(new Error('private')).mockResolvedValueOnce({});
  expect((await updateOrderStatus(null, form))?.error).toContain('Refresh the order');
  expect(revalidatePath).not.toHaveBeenCalled();
  expect((await updateOrderStatus(null, form))?.success).toContain('in transit');
  expect(serverApi.put).toHaveBeenLastCalledWith('/api/v1/orders/order/status', {
    status: 'IN_TRANSIT',
    trackingNumber: '0012',
  });
  expect(revalidatePath).toHaveBeenCalledWith('/dashboard/orders/order');
  expect(revalidatePath).toHaveBeenCalledWith('/dashboard/orders');
});

it('clears an empty status filter and never queries an invalid status', async () => {
  const list = async (status: string) =>
    renderToStaticMarkup(await OrdersPage({ searchParams: Promise.resolve({ status }) }));
  expect(await list('PACKED')).toContain('Clear filter');
  expect(filter).toHaveBeenCalledWith('status', 'PACKED');
  expect(await list('REFUNDED')).toContain('Clear filter');
  expect(filter).toHaveBeenCalledWith('status', 'REFUNDED');
  expect(await list('unknown')).toContain('No orders yet');
  expect(filter).not.toHaveBeenCalledWith('status', 'unknown');
});
