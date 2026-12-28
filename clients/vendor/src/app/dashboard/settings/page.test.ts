import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import SettingsPage from './page';

const select = vi.fn().mockReturnThis();
const maybeSingle = vi.fn();
vi.mock('@/lib/auth', () => ({ requireStoreId: () => 'shop' }));
vi.mock('./actions', () => ({ updateStore: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => ({
    from: () => ({ select, eq: () => ({ maybeSingle }) }),
  }),
}));
afterEach(() => vi.unstubAllGlobals());

it('checks public visibility only for a saved boolean opt-in', async () => {
  vi.stubGlobal('React', React);
  for (const showFullAddress of [undefined, null, 'true', false, true]) {
    maybeSingle.mockResolvedValueOnce({
      data: { id: 'shop', name: 'Tea', slug: 'tea', showFullAddress },
    });
    const html = renderToStaticMarkup(await SettingsPage());
    expect(html).toContain('Show my full business address publicly');
    expect(html.match(/Buyer invoices always include/g)).toHaveLength(1);
    const checkbox = html.match(/<input[^>]*aria-describedby="address-notice"[^>]*>/)?.[0];
    expect(checkbox).toBeDefined();
    expect(checkbox?.includes('checked')).toBe(showFullAddress === true);
  }
  expect(select).toHaveBeenCalledWith(
    expect.stringContaining('showFullAddress:metadata->showFullAddress')
  );
});
