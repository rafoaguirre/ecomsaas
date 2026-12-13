import { expect, it, vi } from 'vitest';
import { OrderStatus, PaymentMethod, PaymentStatus, vendorTransitions } from '@ecomsaas/domain';
import { UpdateOrderStatus } from './UpdateOrderStatus';
import { ok } from '@ecomsaas/domain';
import type { OrderRepository } from '../../ports';
it.each([PaymentStatus.Pending, PaymentStatus.Failed, PaymentStatus.ReviewRequired])(
  'blocks unpaid Stripe fulfillment (%s)',
  async (status) => {
    const save = vi.fn();
    const uc = new UpdateOrderStatus({
      findById: async () =>
        ok({ status: OrderStatus.Placed, payment: { method: PaymentMethod.Stripe, status } }),
      save,
    } as unknown as OrderRepository);
    expect((await uc.execute({ orderId: 'test', status: OrderStatus.Confirmed })).isErr()).toBe(
      true
    );
    expect(save).not.toHaveBeenCalled();
  }
);
it('keeps cash confirmation separate from provider and inventory actions', () => {
  expect(vendorTransitions('PLACED', 'CASH', 'PENDING')).toEqual(['CONFIRMED']);
  expect(vendorTransitions('PARTIALLY_REFUNDED', 'STRIPE', 'PAID')).toEqual([]);
  expect(vendorTransitions('DELIVERED', 'STRIPE', 'PAID')).toEqual(['COMPLETED']);
  expect(vendorTransitions('CONFIRMED', 'STRIPE', 'PAID')).toEqual(['PROCESSING']);
});
