import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '@ecomsaas/api-client';
import { serverApi } from '@/lib/server-api-client';
import { updateProduct } from './actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth', () => ({ getStoreIdForAction: async () => ({ storeId: 'shop' }) }));
vi.mock('@/lib/server-api-client', () => ({ serverApi: { put: vi.fn() } }));
const original = {
  id: '00000000-0000-4000-a000-000000000001',
  slug: 'tea',
  name: 'Tea',
  description: null,
  price_amount: 350,
  price_currency: 'CAD',
  tags: ['tea'],
  availability: 'AVAILABLE',
  is_active: true,
};
const form = (name: string, price: string) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({
    name,
    price,
    currency: 'CAD',
    isActive: 'on',
    tags: 'tea',
    description: '',
    availability: 'AVAILABLE',
  }))
    f.set(k, v);
  return f;
};
afterEach(() => vi.resetAllMocks());
it('keeps independent changes separate and sends the values from the original form', async () => {
  await updateProduct(original, null, form('Green tea', '3.50'));
  const expected = {
    name: 'Tea',
    description: null,
    tags: ['tea'],
    price: { amount: '350', currency: 'CAD' },
    isActive: true,
    availability: 'AVAILABLE',
  };
  expect(vi.mocked(serverApi.put).mock.calls[0]?.[1]).toEqual({ expected, name: 'Green tea' });
  await updateProduct(original, null, form('Tea', '4.00'));
  expect(vi.mocked(serverApi.put).mock.calls[1]?.[1]).toEqual({
    expected,
    price: { amount: '400', currency: 'CAD' },
  });
});
it('preserves unchecked visibility and keeps normalized tags out of unrelated writes', async () => {
  const data = form('Tea', '3.50');
  data.delete('isActive');
  await updateProduct({ ...original, tags: [' tea '] }, null, data);
  expect(vi.mocked(serverApi.put).mock.calls[0]?.[1]).toEqual({
    expected: expect.objectContaining({ tags: [' tea '], isActive: true }),
    isActive: false,
  });
});

it('clears a description explicitly and shows a safe conflict message', async () => {
  vi.mocked(serverApi.put).mockRejectedValue(new ApiError(409, 'internal details'));
  const state = await updateProduct({ ...original, description: 'Old' }, null, form('Tea', '3.50'));
  expect(vi.mocked(serverApi.put).mock.calls[0]?.[1]).toMatchObject({
    description: '',
    expected: { description: 'Old' },
  });
  expect(state?.conflict).toBe(true);
  expect(state?.error).toMatch(/reload/i);
  expect(state?.error).not.toContain('internal details');
});
