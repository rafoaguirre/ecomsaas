import { describe, expect, it, vi } from 'vitest';
import {
  StripePaymentReconciliationGateway,
  mapStripePaymentState,
} from './StripePaymentReconciliationGateway.js';

describe('mapStripePaymentState', () => {
  it('maps succeeded intents to paid', () => {
    expect(mapStripePaymentState('succeeded')).toBe('paid');
  });

  it('keeps requires_payment_method retryable', () => {
    expect(mapStripePaymentState('requires_payment_method')).toBe('pending');
  });

  it('maps requires_action to processing', () => {
    expect(mapStripePaymentState('requires_action')).toBe('processing');
  });
});

describe('StripePaymentReconciliationGateway', () => {
  it('requires a confirmed provider cancellation result', async () => {
    const stripe = {
      paymentIntents: {
        retrieve: vi.fn(),
        cancel: vi.fn().mockResolvedValue({
          id: 'pi_123',
          status: 'canceled',
          amount_received: 0,
          amount_capturable: 0,
          metadata: { orderId: 'order' },
          amount: 2000,
          currency: 'cad',
        }),
      },
    };
    const gateway = new StripePaymentReconciliationGateway(stripe);
    await expect(gateway.cancelPayment('pi_123')).resolves.toMatchObject({
      state: 'cancelled',
      cancellationOrderId: 'order',
      providerPaymentId: 'pi_123',
    });
    expect(stripe.paymentIntents.cancel).toHaveBeenCalledWith('pi_123');
  });

  it('returns normalized provider status details', async () => {
    const stripe = {
      paymentIntents: {
        cancel: vi.fn(),
        retrieve: vi.fn().mockResolvedValue({
          id: 'pi_123',
          status: 'succeeded',
          amount: 2000,
          amount_received: 1500,
          currency: 'cad',
          last_payment_error: null,
        }),
      },
    };

    const gateway = new StripePaymentReconciliationGateway(stripe);

    await expect(gateway.lookupPaymentStatus('pi_123')).resolves.toEqual({
      providerPaymentId: 'pi_123',
      state: 'paid',
      rawStatus: 'succeeded',
      amount: 1500,
      currency: 'cad',
      failureReason: undefined,
    });
  });
});
