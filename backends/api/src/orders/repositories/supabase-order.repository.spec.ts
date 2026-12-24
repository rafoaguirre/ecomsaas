import { describe, expect, it, vi } from 'vitest';
import { OrderModel, PaymentMethod, PaymentStatus } from '@ecomsaas/domain';
import type { CreateOrderInput } from '@ecomsaas/domain';
import { serializeOrderForSave, type SupabaseClient } from '@ecomsaas/infrastructure/database';
import { SupabaseOrderRepository } from './supabase-order.repository';

const input: Omit<CreateOrderInput, 'referenceId'> = {
  id: 'order-1',
  storeId: 'store-1',
  userId: 'buyer-1',
  items: [
    {
      id: 'item-1',
      productId: 'product-1',
      productName: 'Widget',
      quantity: 2,
      unitPrice: { amount: 1000n, currency: 'USD' },
      subtotal: { amount: 2000n, currency: 'USD' },
      total: { amount: 2000n, currency: 'USD' },
    },
  ],
  payment: {
    method: PaymentMethod.Stripe,
    status: PaymentStatus.Pending,
    amount: { amount: 2000n, currency: 'USD' },
  },
};

describe('SupabaseOrderRepository transactional placement', () => {
  it('returns the committed RPC aggregate without a separate reference, reservation or read', async () => {
    const saved = serializeOrderForSave(OrderModel.create({ ...input, referenceId: 'ORD-000010' }));
    const client = {
      rpc: vi.fn().mockResolvedValue({
        data: { ...saved.orderPayload, order_items: saved.itemPayloads },
        error: null,
      }),
      from: vi.fn(),
    };
    const repository = new SupabaseOrderRepository(client as unknown as SupabaseClient);
    const result = await repository.placeOrder(input);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.referenceId).toBe('ORD-000010');
      expect(result.value.items[0]?.quantity).toBe(2);
      expect(result.value.total).toEqual({ amount: 2000n, currency: 'USD' });
      expect(result.value.payment.status).toBe(PaymentStatus.Pending);
    }
    expect(client.rpc).toHaveBeenCalledExactlyOnceWith(
      'place_order_atomic_v3',
      expect.objectContaining({
        p_order: expect.objectContaining({ id: 'order-1', store_id: 'store-1' }),
        p_items: [expect.objectContaining({ product_id: 'product-1', quantity: 2 })],
      })
    );
    expect(client.from).not.toHaveBeenCalled();
  });

  it('converts a committed refusal to a typed conflict without returning an order', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { conflict: true }, error: null });
    const result = await new SupabaseOrderRepository({ rpc } as never).placeOrder(input);
    expect(result.isErr() && result.error).toMatchObject({
      code: 'CONCURRENCY_ERROR',
      details: { reason: 'CHECKOUT_CONFLICT' },
    });
  });

  it('returns transaction failures to the placement use case', async () => {
    const client = {
      rpc: vi
        .fn()
        .mockResolvedValue({ data: null, error: { message: 'insufficient stock', code: 'P0001' } }),
    };
    const result = await new SupabaseOrderRepository(
      client as unknown as SupabaseClient
    ).placeOrder(input);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) expect(result.error.message).toBe('Failed to place order');
  });
});

it.each([
  ['40001', 'catalog detail'],
  ['P0001', 'Insufficient stock for product example'],
])('reports placement conflicts safely (%s)', async (code, message) => {
  const rpc = vi.fn().mockResolvedValue({ data: null, error: { code, message } });
  const result = await new SupabaseOrderRepository({ rpc } as never).placeOrder(input);
  expect(result.isErr() && result.error).toMatchObject({
    code: 'CONCURRENCY_ERROR',
    message: 'Store or inventory changed. Refresh your cart.',
  });
});
