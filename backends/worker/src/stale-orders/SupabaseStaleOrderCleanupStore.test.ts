import { describe, expect, it, vi } from 'vitest';
import {
  FulfillmentType,
  OrderModel,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from '@ecomsaas/domain';
import { SupabaseStaleOrderCleanupStore } from './SupabaseStaleOrderCleanupStore.js';

function createOrder(): OrderModel {
  return OrderModel.fromData({
    id: 'order-1',
    storeId: 'store-1',
    userId: 'user-1',
    referenceId: 'ORD-0001',
    status: OrderStatus.Cancelled,
    items: [
      {
        id: 'item-1',
        productId: 'product-1',
        productName: 'Coffee Beans',
        quantity: 2,
        unitPrice: { amount: 1000n, currency: 'CAD' },
        subtotal: { amount: 2000n, currency: 'CAD' },
        total: { amount: 2000n, currency: 'CAD' },
        metadata: {},
      },
    ],
    subtotal: { amount: 2000n, currency: 'CAD' },
    total: { amount: 2000n, currency: 'CAD' },
    payment: {
      method: PaymentMethod.Stripe,
      status: PaymentStatus.Pending,
      amount: { amount: 2000n, currency: 'CAD' },
    },
    fulfillment: { type: FulfillmentType.Delivery },
    notes: [],
    metadata: {},
    createdAt: new Date('2026-04-10T00:00:00.000Z'),
    updatedAt: new Date('2026-04-15T00:00:00.000Z'),
  });
}

function createSupabaseMock(rpcResult: {
  data?: number | null;
  error: { code?: string; message: string } | null;
}) {
  return {
    rpc: vi.fn().mockResolvedValue(rpcResult),
  };
}

describe('SupabaseStaleOrderCleanupStore', () => {
  it('requests an explicitly bounded RPC page with the stable cursor', async () => {
    const result = { data: [], error: null };
    const query = { overrideTypes: vi.fn().mockResolvedValue(result) };
    const supabase = { rpc: vi.fn().mockReturnValue(query) };
    const store = new SupabaseStaleOrderCleanupStore(supabase as never);
    const after = { createdAt: new Date('2026-12-01T00:00:00.123Z'), id: 'order-last' };
    await expect(
      store.findStaleOrders({ placedBefore: new Date('2026-12-02T00:00:00Z'), after })
    ).resolves.toEqual([]);
    expect(supabase.rpc).toHaveBeenCalledWith('find_stale_orders_for_cleanup', {
      p_placed_before: '2026-12-02T00:00:00.000Z',
      p_limit: 100,
      p_after_created_at: '2026-12-01T00:00:00.123Z',
      p_after_id: 'order-last',
    });
  });

  it('rejects a malformed page instead of treating it as an empty queue', async () => {
    const supabase = { rpc: () => ({ overrideTypes: async () => ({ data: {}, error: null }) }) };
    const store = new SupabaseStaleOrderCleanupStore(supabase as never);
    await expect(store.findStaleOrders({ placedBefore: new Date() })).rejects.toThrow(
      'Invalid stale-order page result'
    );
  });
  it('returns the committed inventory count from the versioned RPC, including zero', async () => {
    const supabase = createSupabaseMock({ data: 0, error: null });
    const store = new SupabaseStaleOrderCleanupStore(supabase as never);
    await expect(store.cancelOrder(createOrder(), createOrder())).resolves.toEqual({
      status: 'cancelled',
      unitsReleased: 0,
    });
    expect(supabase.rpc).toHaveBeenCalledWith(
      'cancel_stale_order_safely_v2',
      expect.objectContaining({ p_order_id: 'order-1' })
    );
  });

  it('rejects a missing inventory count', async () => {
    const supabase = createSupabaseMock({ data: null, error: null });
    const store = new SupabaseStaleOrderCleanupStore(supabase as never);
    await expect(store.cancelOrder(createOrder(), createOrder())).rejects.toThrow(
      'Invalid released inventory count'
    );
  });

  it('returns conflict when optimistic concurrency rejects the cancellation', async () => {
    const supabase = createSupabaseMock({
      error: { code: '40001', message: 'Optimistic concurrency conflict' },
    });
    const store = new SupabaseStaleOrderCleanupStore(supabase as never);

    await expect(store.cancelOrder(createOrder(), createOrder())).resolves.toEqual({
      status: 'conflict',
    });
  });

  it('throws when cancellation fails for another reason', async () => {
    const supabase = createSupabaseMock({
      error: { code: 'P0001', message: 'Inventory restore failed' },
    });
    const store = new SupabaseStaleOrderCleanupStore(supabase as never);

    await expect(store.cancelOrder(createOrder(), createOrder())).rejects.toThrow(
      'Failed to cancel stale order order-1: Inventory restore failed'
    );
  });
});
