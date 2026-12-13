import { describe, expect, it, vi } from 'vitest';
import {
  FulfillmentType,
  PaymentMethod,
  OrderModel,
  OrderStatus,
  PaymentStatus,
  err,
  ok,
} from '@ecomsaas/domain';
import type { OrderRepository, StoreRepository } from '@ecomsaas/application/ports';
import type { OwnershipVerifier } from '../common/authorization/ownership-verifier';
import type { PlaceOrder, UpdateOrderStatus } from '@ecomsaas/application/use-cases';
import type { AuthUser } from '../auth/types/auth-user';
import { OrdersService } from './orders.service';

describe('OrdersService direct placement', () => {
  it('persists server-owned never-started payment setup for direct electronic orders', async () => {
    const placeOrder = { execute: vi.fn().mockResolvedValue(err(new Error('placement failed'))) };
    // Only the placement dependency runs on the failed-placement path.
    const service = new OrdersService(
      placeOrder as unknown as PlaceOrder,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never
    );
    await expect(
      service.create(
        'store-1',
        {
          items: [],
          paymentMethod: PaymentMethod.Stripe,
          fulfillment: { type: FulfillmentType.Delivery },
          metadata: { paymentSetup: 'started', source: 'test' },
        },
        { id: 'user-1' } as AuthUser
      )
    ).rejects.toThrow('placement failed');
    expect(placeOrder.execute).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { paymentSetup: 'not_started', source: 'test' } })
    );
  });
});

describe('Order mutation responses', () => {
  const amount = { amount: 1250n, currency: 'CAD' as const };
  const order = OrderModel.create({
    id: 'order-1',
    storeId: 'store-1',
    userId: 'buyer-1',
    referenceId: 'ORD-000001',
    items: [
      {
        id: 'item',
        productId: 'product',
        productName: 'Coffee',
        quantity: 1,
        unitPrice: amount,
        subtotal: amount,
        total: amount,
      },
    ],
    payment: { amount, method: PaymentMethod.Stripe, status: PaymentStatus.Paid },
  });
  function setup() {
    const place = { execute: vi.fn().mockResolvedValue(ok(order)) };
    const update = { execute: vi.fn().mockResolvedValue(ok(order.confirm().markProcessing())) };
    const names = { findDisplayName: vi.fn().mockResolvedValue(null) };
    const ownership = { verifyStoreOwnership: vi.fn().mockResolvedValue(undefined) };
    const service = new OrdersService(
      place as unknown as PlaceOrder,
      undefined as never,
      undefined as never,
      update as unknown as UpdateOrderStatus,
      { findById: async () => ok(order.confirm()) } as unknown as OrderRepository,
      { findById: async () => ok({ name: 'Coffee Shop' }) } as unknown as StoreRepository,
      names,
      ownership as unknown as OwnershipVerifier
    );
    return { service, place, update, names, ownership };
  }
  it('returns a committed order even without a customer name', async () => {
    const { service, place, names } = setup();
    const result = await service.create(
      order.storeId,
      {
        items: [{ productId: 'product', quantity: 1 }],
        paymentMethod: PaymentMethod.Stripe,
        fulfillment: { type: FulfillmentType.Shipping },
      },
      { id: order.userId, role: 'Customer', email: null }
    );
    expect(place.execute).toHaveBeenCalledTimes(1);
    expect(names.findDisplayName).toHaveBeenCalledWith(order.userId);
    expect(result).toMatchObject({
      customerName: 'Customer',
      id: order.id,
      storeName: 'Coffee Shop',
    });
  });
  it('returns the vendor update once and looks up the buyer, not the vendor', async () => {
    const { service, update, names, ownership } = setup();
    const vendor = { id: 'vendor-1', role: 'Vendor', email: null };
    const result = await service.updateStatus(order.id, { status: OrderStatus.Processing }, vendor);
    expect(ownership.verifyStoreOwnership).toHaveBeenCalledWith(order.storeId, vendor);
    expect(update.execute).toHaveBeenCalledTimes(1);
    expect(names.findDisplayName).toHaveBeenCalledWith(order.userId);
    expect(result).toMatchObject({ status: OrderStatus.Processing, customerName: 'Customer' });
  });
  it('propagates a failed update without attempting enrichment', async () => {
    const { service, update, names } = setup();
    update.execute.mockResolvedValueOnce(err(new Error('save failed')));
    await expect(
      service.updateStatus(
        order.id,
        { status: OrderStatus.Processing },
        { id: 'vendor', role: 'Vendor', email: null }
      )
    ).rejects.toThrow('save failed');
    expect(names.findDisplayName).not.toHaveBeenCalled();
  });
});
