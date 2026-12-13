import { it, expect, vi } from 'vitest';
import { ProductModel } from '@ecomsaas/domain';
import { SupabaseProductRepository } from './supabase-product.repository';
it('omits inventory on rename and uses the previous inventory as an explicit edit condition', async () => {
  const query = {
    update: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
  };
  const repo = new SupabaseProductRepository({ from: () => query } as never);
  const inventory = { trackQuantity: true, quantity: 5 };
  const product = ProductModel.create({
    id: 'p',
    storeId: 's',
    name: 'Coffee',
    slug: 'coffee',
    price: { amount: 200n, currency: 'CAD' },
    inventory,
    metadata: { origin: 'test' },
  });
  await repo.updateCatalog(product.editCatalog({ name: 'Renamed' }), {
    isActive: false,
    inventoryChanged: false,
    previousInventory: inventory,
  });
  const payload = query.update.mock.calls[0]?.[0];
  expect(payload).not.toHaveProperty('inventory');
  expect(payload).toMatchObject({
    is_active: false,
    name: 'Renamed',
    metadata: { origin: 'test' },
  });
  const result = await repo.updateCatalog(product, {
    inventoryChanged: true,
    previousInventory: inventory,
  });
  expect(query.eq).toHaveBeenCalledWith('inventory', JSON.stringify(inventory));
  expect(result.isErr()).toBe(true);
});
