import { describe, expect, it, vi } from 'vitest';
import { SupabaseLowStockAlertSource } from './SupabaseLowStockAlertSource';

function product(id: string, store: string, quantity: number, lowStockThreshold?: number) {
  return {
    id,
    name: id,
    slug: id,
    inventory: { trackQuantity: true, quantity, lowStockThreshold },
    stores: {
      id: store,
      name: store,
      slug: store,
      email: store + '@example.test',
      is_active: true,
    },
  };
}

function createSource() {
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    not: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    gt: vi.fn().mockReturnThis(),
    returns: vi.fn().mockResolvedValue({ data: [], error: null }),
  };
  const source = new SupabaseLowStockAlertSource({ from: () => query } as never);
  return { source, query };
}

describe('SupabaseLowStockAlertSource', () => {
  it('uses the last product ID even when the server caps pages below the requested size', async () => {
    const { source, query } = createSource();
    query.returns
      .mockResolvedValueOnce({
        data: [product('001', 'Alpha', 4), product('002', 'Alpha', 40)],
        error: null,
      })
      .mockResolvedValueOnce({
        data: [product('003', 'Beta', 2), product('004', 'Alpha', 1)],
        error: null,
      })
      .mockResolvedValueOnce({
        data: [product('005', 'Gamma', 1, 0), product('006', 'Gamma', 0, 0)],
        error: null,
      });
    const alerts = await source.findStoresNeedingAlerts({ threshold: 10 });
    expect(query.order).toHaveBeenCalledWith('id', { ascending: true });
    expect(query.limit).toHaveBeenCalledWith(500);
    expect(query.gt.mock.calls).toEqual([
      ['id', '002'],
      ['id', '004'],
      ['id', '006'],
    ]);
    expect(
      alerts.map(({ storeId, products }) => [storeId, products.map((p) => p.productId)])
    ).toEqual([
      ['Alpha', ['004', '001']],
      ['Beta', ['003']],
      ['Gamma', ['006']],
    ]);
  });

  it('rejects an incomplete scan so a partial store alert cannot claim the whole day', async () => {
    const { source, query } = createSource();
    query.returns
      .mockResolvedValueOnce({ data: [product('001', 'Alpha', 4)], error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'database unavailable' } });
    await expect(source.findStoresNeedingAlerts({ threshold: 10 })).rejects.toThrow(
      'database unavailable'
    );
  });
});
