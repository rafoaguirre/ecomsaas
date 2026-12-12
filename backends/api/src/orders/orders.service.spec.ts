import { describe, expect, it, vi } from 'vitest';
import { FulfillmentType, PaymentMethod, err } from '@ecomsaas/domain';
import type { PlaceOrder } from '@ecomsaas/application/use-cases';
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
