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
