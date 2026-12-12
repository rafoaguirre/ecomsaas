import { describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config';
import { StripePaymentGateway } from './stripe-payment.gateway';

describe('Stripe webhook receipt', () => {
  function parse(amountReceived?: number) {
    const gateway = new StripePaymentGateway(new ConfigService<AppConfig, true>());
    vi.spyOn(gateway, 'constructWebhookEvent').mockReturnValue({
      id: 'evt_partial',
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: 'pi_partial',
          amount: 2000,
          amount_received: amountReceived,
          currency: 'usd',
          metadata: { orderId: 'order-1' },
        },
      },
    });
    return gateway.parseWebhookEvent(new Uint8Array(), 'signature');
  }

  it('uses the actual amount received, including a partial capture', () => {
    expect(parse(1500)).toMatchObject({ kind: 'PaymentConfirmed', amount: 1500, currency: 'usd' });
  });

  it('fails closed if Stripe omits the amount received', () => {
    expect(() => parse()).toThrow('valid received amount');
  });
});
