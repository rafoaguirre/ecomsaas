import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '@ecomsaas/api-client';
import { serverApi } from '@/lib/server-api-client';
import { createProduct, updateProduct } from './actions';
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth', () => ({ getStoreIdForAction: async () => ({ storeId: 'shop' }) }));
vi.mock('@/lib/server-api-client', () => ({ serverApi: { put: vi.fn(), post: vi.fn() } }));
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

it.each([
  ['1000000', /999999\.99/],
  ['0.00', /0\.01/],
  ['-1', /0\.01/],
  ['1.234', /decimal places/],
  ['1e2', /decimal places/],
  ['', /price/],
])('rejects price %j before any create or edit request', async (value, message) => {
  const data = form('Tea', value);
  expect((await createProduct(null, data))?.error).toMatch(message);
  expect((await updateProduct(original, null, data))?.error).toMatch(message);
  expect(serverApi.post).not.toHaveBeenCalled();
  expect(serverApi.put).not.toHaveBeenCalled();
});

it.each([
  ['0.01', '1'],
  ['.50', '50'],
  ['999999.99', '99999999'],
])('converts %s to exact cents on create and edit', async (value, amount) => {
  const data = form('Tea', value);
  await createProduct(null, data);
  await updateProduct(original, null, data);
  for (const request of [serverApi.post, serverApi.put]) {
    expect(vi.mocked(request).mock.lastCall?.[1]).toMatchObject({
      price: { amount, currency: 'CAD' },
    });
  }
});

it.each([0, 100_000_000])(
  'leaves a saved price of %i cents alone only when unchanged',
  async (amount) => {
    const product = { ...original, price_amount: amount };
    const data = form('Mint tea', (amount / 100).toFixed(2));
    await updateProduct(product, null, data);
    expect(vi.mocked(serverApi.put).mock.lastCall?.[1]).toEqual({
      expected: expect.objectContaining({ price: { amount: String(amount), currency: 'CAD' } }),
      name: 'Mint tea',
    });
    data.set('currency', 'USD');
    expect((await updateProduct(product, null, data))?.error).toMatch(/price/);
    expect(serverApi.put).toHaveBeenCalledTimes(1);
  }
);

it('rejects duplicate controls and requires a supported currency for price changes', async () => {
  const data = form('Tea', '4.00');
  data.append('price', '3.50');
  expect((await createProduct(null, data))?.error).toMatch(/price/);
  data.set('price', '4.00');
  data.set('currency', 'BTC');
  expect((await updateProduct({ ...original, price_currency: 'BTC' }, null, data))?.error).toMatch(
    /currency/
  );
  expect(serverApi.post).not.toHaveBeenCalled();
  expect(serverApi.put).not.toHaveBeenCalled();
});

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

const tracked = { trackQuantity: true, quantity: 4, lowStockThreshold: 2 };
const stocked = { ...original, inventory: tracked };
function stockForm(quantity = '4', threshold = '2') {
  const data = form('Tea', '3.50');
  data.set('tracking', 'on');
  data.set('quantity', quantity);
  data.set('lowStockThreshold', threshold);
  return data;
}

it('creates tracked products with zero stock and threshold, leaving untracked products alone', async () => {
  await createProduct(null, stockForm('0', '0'));
  expect(vi.mocked(serverApi.post).mock.calls[0]?.[1]).toMatchObject({
    storeId: 'shop',
    inventory: { trackQuantity: true, quantity: 0, lowStockThreshold: 0 },
  });
  const untracked = form('Tea', '3.50');
  untracked.set('tracking', 'off');
  await createProduct(null, untracked);
  expect(vi.mocked(serverApi.post).mock.calls[1]?.[1]).not.toHaveProperty('inventory');
  await createProduct(null, form('Tea', '3.50'));
  expect(vi.mocked(serverApi.post).mock.calls[2]?.[1]).not.toHaveProperty('inventory');
});

async function expectRejectedStock(data: FormData) {
  expect((await createProduct(null, data))?.error).toMatch(/stock tracking/i);
  expect((await updateProduct(stocked, null, data))?.error).toMatch(/stock tracking/i);
  expect(serverApi.post).not.toHaveBeenCalled();
  expect(serverApi.put).not.toHaveBeenCalled();
}

it.each(['off', null])('rejects stock fields with tracking set to %j', async (mode) => {
  const data = stockForm('0', '');
  if (mode === null) data.delete('tracking');
  else data.set('tracking', mode);
  await expectRejectedStock(data);
  data.delete('lowStockThreshold');
  await expectRejectedStock(data);
  data.delete('quantity');
  data.set('lowStockThreshold', '');
  await expectRejectedStock(data);
});

it.each([
  ['tracking', 'off'],
  ['quantity', '0'],
  ['lowStockThreshold', ''],
])('rejects duplicate %s controls', async (field, value) => {
  const data = stockForm();
  data.append(field, value);
  await expectRejectedStock(data);
});

it.each(['', '-1', '1.5', '1e2', ' 3', '+2', 'Infinity', '1000000000'])(
  'rejects invalid count %j before any write',
  async (value) => {
    expect((await createProduct(null, stockForm(value)))?.error).toMatch(/quantity/i);
    if (value)
      expect((await updateProduct(stocked, null, stockForm('4', value)))?.error).toMatch(
        /threshold/i
      );
    expect(serverApi.post).not.toHaveBeenCalled();
    expect(serverApi.put).not.toHaveBeenCalled();
  }
);

it('sends the original stock or null only on an intentional inventory change', async () => {
  await updateProduct(original, null, stockForm('3', ''));
  expect(vi.mocked(serverApi.put).mock.calls[0]?.[1]).toEqual({
    expected: expect.objectContaining({ inventory: null }),
    inventory: { trackQuantity: true, quantity: 3 },
  });
  const rename = stockForm();
  rename.set('name', 'Matcha');
  await updateProduct(stocked, null, rename);
  const patch = vi.mocked(serverApi.put).mock.calls[1]?.[1];
  expect(patch).toMatchObject({ name: 'Matcha' });
  expect(patch).not.toHaveProperty('inventory');
  expect(patch).not.toHaveProperty('expected.inventory');
  await updateProduct(stocked, null, form('Tea', '4.00'));
  expect(vi.mocked(serverApi.put).mock.calls[2]?.[1]).not.toHaveProperty('inventory');
});

it('distinguishes changing the count, resetting the threshold, and stopping tracking', async () => {
  const off = form('Tea', '3.50');
  off.set('tracking', 'off');
  const quantityOnly = stockForm('8');
  quantityOnly.delete('lowStockThreshold');
  for (const [data, inventory] of [
    [stockForm('0'), { quantity: 0 }],
    [quantityOnly, { quantity: 8 }],
    [stockForm('4', '0'), { lowStockThreshold: 0 }],
    [stockForm('4', ''), { lowStockThreshold: null }],
    [off, { trackQuantity: false }],
  ] as const) {
    await updateProduct(stocked, null, data);
    expect(vi.mocked(serverApi.put).mock.lastCall?.[1]).toEqual({
      expected: expect.objectContaining({ inventory: tracked }),
      inventory,
    });
  }
});

it('never reflects service details and requires a reload on stock conflict', async () => {
  const error = new ApiError(409, 'internal details');
  vi.mocked(serverApi.post).mockRejectedValue(error);
  vi.mocked(serverApi.put).mockRejectedValue(error);
  expect((await createProduct(null, stockForm()))?.error).not.toContain('internal details');
  expect(await updateProduct(stocked, null, stockForm('8'))).toMatchObject({
    conflict: true,
    error: expect.stringMatching(/reload/i),
  });
});

it('does not rewrite a count restored above the entry limit when changing a price or threshold', async () => {
  const inventory = { ...tracked, quantity: 1_000_000_000, lowStockThreshold: 1_000_000_001 };
  const product = { ...original, inventory };
  const price = stockForm(String(inventory.quantity), String(inventory.lowStockThreshold));
  price.set('price', '4.50');
  await updateProduct(product, null, price);
  const patch = vi.mocked(serverApi.put).mock.lastCall?.[1];
  expect(patch).toMatchObject({ price: { amount: '450' } });
  expect(patch).not.toHaveProperty('inventory');
  await updateProduct(product, null, stockForm(String(inventory.quantity), '4'));
  expect(vi.mocked(serverApi.put).mock.lastCall?.[1]).toEqual({
    expected: expect.objectContaining({ inventory }),
    inventory: { lowStockThreshold: 4 },
  });
  expect((await updateProduct(product, null, stockForm('1000000001')))?.error).toMatch(/quantity/i);
});

it('rejects an explicitly submitted zero-byte image instead of silently saving the other fields', async () => {
  const data = form('Tea', '3.50');
  data.set('image', new File([], 'empty.webp', { type: 'image/webp' }));
  expect((await createProduct(null, data))?.error).toMatch(/JPEG/);
  expect(
    (await updateProduct({ ...original, imageVersion: 'a'.repeat(64) }, null, data))?.error
  ).toMatch(/JPEG/);
  expect(serverApi.post).not.toHaveBeenCalled();
  expect(serverApi.put).not.toHaveBeenCalled();
});

it('does not turn malformed or conflicting file controls into a removal', async () => {
  const photo = new File(['image'], 'tea.webp', { type: 'image/webp' });
  for (const entries of [['off'], [''], ['on', 'off'], [photo]]) {
    const data = form('Tea', '3.50');
    for (const entry of entries) data.append('removeImage', entry);
    expect(
      (await updateProduct({ ...original, imageVersion: 'a'.repeat(64) }, null, data))?.error
    ).toBeTruthy();
  }
  const data = form('Tea', '3.50');
  data.set('image', photo);
  data.set('removeImage', 'on');
  expect(
    (await updateProduct({ ...original, imageVersion: 'a'.repeat(64) }, null, data))?.error
  ).toBeTruthy();
  expect(serverApi.put).not.toHaveBeenCalled();
});
