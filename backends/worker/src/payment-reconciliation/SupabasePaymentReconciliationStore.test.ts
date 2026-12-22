import { describe, expect, it, vi } from 'vitest';
import {
  FulfillmentType,
  OrderModel,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from '@ecomsaas/domain';
import type { PersistedOrderRow } from '@ecomsaas/infrastructure/database';
import { SupabasePaymentReconciliationStore } from './SupabasePaymentReconciliationStore.js';

function createOrderRow(overrides: Partial<PersistedOrderRow> = {}): PersistedOrderRow {
  return {
    id: 'order-1',
    store_id: 'store-1',
    user_id: 'user-1',
    reference_id: 'ORD-0001',
    status: OrderStatus.Placed,
    subtotal_amount: '2000',
    subtotal_currency: 'CAD',
    tax_amount: null,
    tax_currency: null,
    discount_amount: null,
    discount_currency: null,
    delivery_fee_amount: null,
    delivery_fee_currency: null,
    total_amount: '2000',
    total_currency: 'CAD',
    payment: {
      method: 'STRIPE',
      status: 'INITIATED',
      amount_value: '2000',
      amount_currency: 'CAD',
      provider: 'stripe',
      providerPaymentId: 'pi_123',
    },
    fulfillment: { type: 'DELIVERY' },
    notes: [],
    metadata: {},
    created_at: '2026-05-09T00:00:00.000Z',
    updated_at: '2026-05-09T00:00:00.000Z',
    order_items: [
      {
        id: 'item-1',
        order_id: 'order-1',
        product_id: 'product-1',
        product_name: 'Coffee Beans',
        variant_id: null,
        variant_name: null,
        quantity: 2,
        unit_price_amount: '1000',
        unit_price_currency: 'CAD',
        subtotal_amount: '2000',
        subtotal_currency: 'CAD',
        discount_amount: null,
        discount_currency: null,
        total_amount: '2000',
        total_currency: 'CAD',
        metadata: {},
      },
    ],
    ...overrides,
  };
}

function createOrderModel(): OrderModel {
  return OrderModel.fromData({
    id: 'order-1',
    storeId: 'store-1',
    userId: 'user-1',
    referenceId: 'ORD-0001',
    status: OrderStatus.Placed,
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
      status: PaymentStatus.Initiated,
      amount: { amount: 2000n, currency: 'CAD' },
      provider: 'stripe',
      providerPaymentId: 'pi_123',
    },
    fulfillment: { type: FulfillmentType.Delivery },
    notes: [],
    metadata: {},
    createdAt: new Date('2026-05-09T00:00:00.000Z'),
    updatedAt: new Date('2026-05-09T00:00:00.000Z'),
  });
}

describe('SupabasePaymentReconciliationStore', () => {
  it('holds only the original order and treats a racing outcome as a conflict', async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: true })
      .mockResolvedValueOnce({ data: false })
      .mockResolvedValueOnce({ data: null, error: { message: 'internal details' } });
    const store = new SupabasePaymentReconciliationStore({ rpc } as never);
    const order = createOrderModel();
    expect(await store.holdUnverifiedPayment(order)).toBe('saved');
    expect(rpc).toHaveBeenCalledExactlyOnceWith('hold_unverified_checkout_payment', {
      p_order_id: order.id,
      p_expected_status: OrderStatus.Placed,
      p_expected_payment_status: PaymentStatus.Initiated,
      p_provider_payment_id: 'pi_123',
    });
    expect(await store.holdUnverifiedPayment(order)).toBe('conflict');
    await expect(store.holdUnverifiedPayment(order)).rejects.toThrow(
      'Could not persist payment review'
    );
  });
  it('uses bounded database eligibility so healthy paid orders cannot starve repairs', async () => {
    const query = {
      overrideTypes: vi.fn().mockResolvedValue({
        data: [createOrderRow()],
        error: null,
      }),
    };
    const supabase = {
      from: vi.fn(),
      rpc: vi.fn().mockReturnValue(query),
    };

    const store = new SupabasePaymentReconciliationStore(supabase as never);

    await expect(store.findOrdersNeedingReconciliation()).resolves.toHaveLength(1);
    expect(supabase.rpc).toHaveBeenCalledWith('find_orders_needing_payment_reconciliation', {
      p_limit: 100,
      p_after_created_at: null,
      p_after_id: null,
    });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it('returns conflict when optimistic concurrency rejects the save', async () => {
    const supabase = {
      from: vi.fn(),
      rpc: vi.fn().mockResolvedValue({
        error: { code: '40001', message: 'Optimistic concurrency conflict' },
      }),
    };
    const store = new SupabasePaymentReconciliationStore(supabase as never);

    const order = createOrderModel();
    await expect(
      store.savePaymentOutcome(order, order, {
        id: 'payment-1',
        orderId: order.id,
        storeId: order.storeId,
        provider: 'stripe',
        providerPaymentId: 'pi_123',
        providerEventId: 'reconciliation:pi_123:PAID',
        method: PaymentMethod.Stripe,
        status: PaymentStatus.Paid,
        amount: order.total,
        metadata: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      })
    ).resolves.toBe('conflict');
    expect(supabase.rpc).toHaveBeenCalledWith(
      'reconcile_payment_outcome',
      expect.objectContaining({
        p_expected_status: OrderStatus.Placed,
        p_expected_payment_status: PaymentStatus.Initiated,
        p_provider_payment_id: 'pi_123',
        p_notes: [],
      })
    );
    expect(supabase.from).not.toHaveBeenCalled();
  });
});
