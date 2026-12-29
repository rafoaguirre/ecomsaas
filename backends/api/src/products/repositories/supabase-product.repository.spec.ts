import { it, expect, vi } from 'vitest';
import { ProductModel, ConcurrencyError } from '@ecomsaas/domain';
import { UpdateProduct } from '@ecomsaas/application/use-cases';
import { SupabaseProductRepository } from './supabase-product.repository';

const inventory = { trackQuantity: true, quantity: 5, lowStockThreshold: 2 };
const product = ProductModel.create({
  id: 'p',
  storeId: 's',
  name: 'Coffee',
  slug: 'coffee',
  price: { amount: 200n, currency: 'CAD' },
  inventory,
  metadata: { origin: 'test' },
});

function setup() {
  const single = vi.fn().mockResolvedValue({ data: null, error: { code: '40001' } });
  const rpc = vi.fn().mockReturnValue({ single });
  const repo = new SupabaseProductRepository({ rpc } as never);
  return { rpc, update: new UpdateProduct(repo) };
}

it('sends just the selected fields with their expected values, even after another tab changed the price', async () => {
  const { rpc, update } = setup();
  const result = await update.execute({ product, name: 'Renamed', isActive: false });
  expect(rpc).toHaveBeenCalledWith('edit_catalog_product', {
    p_id: 'p',
    p_store_id: 's',
    p_changes: { name: 'Renamed', is_active: false },
    p_expected: { name: 'Coffee', is_active: true },
  });
  expect(result.isErr() && result.error).toBeInstanceOf(ConcurrencyError);
  await update.execute({
    product,
    price: { amount: 350n, currency: 'CAD' },
    expected: {
      name: 'Tea',
      price: { amount: 150n, currency: 'USD' },
      tags: [],
      isActive: true,
      description: null,
      availability: product.availability,
    },
  });
  expect(rpc).toHaveBeenLastCalledWith('edit_catalog_product', {
    p_id: 'p',
    p_store_id: 's',
    p_expected: { price_amount: '150', price_currency: 'USD' },
    p_changes: { price_amount: '350', price_currency: 'CAD' },
  });
});

it.each([0, '0', 250, null])(
  'preserves the stored compare-at amount %j and its currency when editing',
  async (amount) => {
    const currency = amount === null ? null : 'CAD';
    const row = {
      id: product.id,
      store_id: product.storeId,
      name: product.name,
      slug: product.slug,
      price_amount: 200,
      price_currency: 'CAD',
      compare_at_price_amount: amount,
      compare_at_price_currency: currency,
      availability: product.availability,
      created_at: product.createdAt.toISOString(),
      updated_at: product.updatedAt.toISOString(),
    };
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: row, error: null }),
    };
    const saved = { ...row, compare_at_price_amount: 350, compare_at_price_currency: 'USD' };
    const rpc = vi.fn().mockReturnValue({ single: async () => ({ data: saved, error: null }) });
    const repo = new SupabaseProductRepository({ from: () => query, rpc } as never);
    const current = await repo.findById(product.id);
    if (current.isErr()) throw current.error;
    const result = await new UpdateProduct(repo).execute({
      product: current.value,
      compareAtPrice: { amount: 350n, currency: 'USD' },
    });
    expect(rpc).toHaveBeenCalledWith('edit_catalog_product', {
      p_id: product.id,
      p_store_id: product.storeId,
      p_expected: {
        compare_at_price_amount: amount === null ? null : String(amount),
        compare_at_price_currency: currency,
      },
      p_changes: { compare_at_price_amount: '350', compare_at_price_currency: 'USD' },
    });
    expect(result.isOk() && result.value.compareAtPrice).toEqual({ amount: 350n, currency: 'USD' });
  }
);

it('compares complete inventory and metadata objects before committing merged values', async () => {
  const { rpc, update } = setup();
  await update.execute({ product, inventory: { quantity: 7 }, metadata: { label: 'new' } });
  expect(rpc).toHaveBeenCalledWith('edit_catalog_product', {
    p_id: 'p',
    p_store_id: 's',
    p_expected: { inventory, metadata: { origin: 'test' } },
    p_changes: {
      inventory: { ...inventory, quantity: 7 },
      metadata: { origin: 'test', label: 'new' },
    },
  });
  await update.execute({ product });
  expect(rpc).toHaveBeenCalledOnce();
});

it('uses the shopper projection for detail, counts and filtered searches, retaining owner access to hidden rows', async () => {
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    range: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: null }),
    returns: vi.fn().mockResolvedValue({ data: [], count: 0 }),
  };
  const from = vi.fn().mockReturnValue(query);
  const repo = new SupabaseProductRepository({ from } as never);
  await repo.findById('p', { activeOnly: true });
  await repo.findByStoreId('s', { activeOnly: true, limit: 2, offset: 2 });
  await repo.searchActive({ availability: 'AVAILABLE', limit: 2, offset: 2 });
  await repo.findById('p');
  expect(from.mock.calls.map(([table]) => table)).toEqual([
    'catalog_products_v1',
    'catalog_products_v1',
    'catalog_products_v1',
    'products',
  ]);
  expect(query.eq).toHaveBeenCalledWith('availability', 'AVAILABLE');
  expect(query.select).toHaveBeenCalledWith('*', { count: 'exact' });
});

it('merges against exactly the stock the editor saw, including the first edit of a null inventory', async () => {
  const { rpc, update } = setup();
  const expected = {
    name: product.name,
    price: product.price,
    tags: [],
    description: null,
    availability: product.availability,
    isActive: true,
  };
  // The API read five units, but this tab saw six before checkout reserved one.
  const before = { ...inventory, quantity: 6 };
  for (const [snapshot, patch, after] of [
    [before, { lowStockThreshold: 0 }, { ...before, lowStockThreshold: 0 }],
    [before, { lowStockThreshold: null }, { trackQuantity: true, quantity: 6 }],
    [before, { trackQuantity: false }, { ...before, trackQuantity: false }],
    [null, { trackQuantity: true, quantity: 0 }, { trackQuantity: true, quantity: 0 }],
  ] as const) {
    const result = await update.execute({
      product,
      expected: { ...expected, inventory: snapshot },
      inventory: patch,
    });
    expect(result.isErr() && result.error).toBeInstanceOf(ConcurrencyError);
    expect(rpc).toHaveBeenLastCalledWith('edit_catalog_product', {
      p_id: product.id,
      p_store_id: product.storeId,
      p_expected: { inventory: snapshot },
      p_changes: { inventory: after },
    });
  }
});

it('treats an offset beyond the store catalog as an empty page and preserves its filtered count', async () => {
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    range: vi.fn().mockReturnThis(),
    returns: vi
      .fn()
      .mockResolvedValueOnce({ error: { code: 'PGRST103' } })
      .mockResolvedValueOnce({ error: null, count: 17, data: [{ id: 'first' }] })
      .mockResolvedValueOnce({ error: { code: '42501', message: 'denied' } }),
  };
  const from = vi.fn().mockReturnValue(query);
  const repo = new SupabaseProductRepository({ from } as never);
  const options = { activeOnly: true, categoryId: 'category', limit: 20, offset: 20 };
  await expect(repo.findByStoreId('s', options)).resolves.toEqual({ data: [], total: 17 });
  expect(from).toHaveBeenCalledExactlyOnceWith('catalog_products_v1');
  expect(query.eq).toHaveBeenCalledWith('store_id', 's');
  expect(query.eq).toHaveBeenCalledWith('category_id', 'category');
  expect(query.order.mock.calls).toEqual([['created_at', { ascending: false }], ['id']]);
  expect(query.range.mock.calls).toEqual([
    [20, 39],
    [0, 0],
  ]);
  await expect(repo.findByStoreId('s', options)).rejects.toThrow('denied');
});
