import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import DashboardPage from './page';
import type { RevenueQuery } from './revenue';

const rpc = vi.fn();
vi.mock('@/lib/auth', () => ({
  requireVendorContext: () => ({
    vendorProfile: {},
    store: { id: 'shop', name: 'Tea', is_active: true, created_at: '2025-01-01' },
  }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => ({
    rpc,
    from: () => ({
      count: 3,
      select() {
        return this;
      },
      eq() {
        return this;
      },
    }),
  }),
}));

beforeEach(() => {
  vi.stubGlobal('React', React);
  vi.useFakeTimers({ now: new Date('2026-01-02T00:15:00Z') });
  rpc.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function render(query: RevenueQuery = {}) {
  return renderToStaticMarkup(await DashboardPage({ searchParams: Promise.resolve(query) }));
}

it('defaults to exact all-time totals and links to inclusive UTC ranges across year boundaries', async () => {
  rpc.mockResolvedValue({
    data: [{ currency: 'CAD', amount: '9007199254740993', previous_amount: '0' }],
  });
  const html = await render();
  expect(rpc).toHaveBeenCalledWith('vendor_paid_revenue', {
    p_store_id: 'shop',
    p_from: null,
    p_to: null,
  });
  expect(html).toContain('CAD 90,071,992,547,409.93');
  expect(html).not.toContain('previous period');
  expect(html).toContain('from=2025-12-27&amp;to=2026-01-02');
  expect(html).toContain('from=2025-12-04&amp;to=2026-01-02');
});

it('reports gains and losses in each currency, even with a zero baseline or no current sales', async () => {
  rpc.mockResolvedValue({
    data: [
      { currency: 'CAD', amount: '350', previous_amount: '0' },
      { currency: 'USD', amount: '0', previous_amount: '5' },
    ],
  });
  const html = await render({ from: '2024-02-29', to: '2024-02-29' });
  expect(rpc).toHaveBeenCalledWith('vendor_paid_revenue', {
    p_store_id: 'shop',
    p_from: '2024-02-29',
    p_to: '2024-02-29',
  });
  expect(html).toContain('CAD 3.50');
  expect(html).toContain('+3.50');
  expect(html).toContain('USD 0.00');
  expect(html).toContain('−0.05');
});

it('rejects malformed, repeated, incomplete, reversed or future dates without reporting all-time revenue', async () => {
  for (const from of ['2025-02-29', ['2025-01-01', '2025-01-02'], undefined, '2025-09-01']) {
    expect(await render({ from, to: '2025-08-31' })).toContain('Choose valid dates');
  }
  expect(await render({ from: '2026-01-02', to: '2026-01-03' })).toContain('Choose valid dates');
  expect(rpc).not.toHaveBeenCalled();
});

it('distinguishes no payments from a failed report', async () => {
  rpc.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: null, error: {} });
  expect(await render()).toContain('No verified payments');
  expect(await render()).toContain('Revenue is unavailable');
});
