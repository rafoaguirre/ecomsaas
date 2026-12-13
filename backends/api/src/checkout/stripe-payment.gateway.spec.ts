import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config';
import { StripePaymentGateway } from './stripe-payment.gateway';

describe('Stripe webhook receipt', () => {
  function parse(amountReceived?: number) {
    const secret = 'local-signature-fixture';
    const gateway = new StripePaymentGateway(
      new ConfigService<AppConfig, true>({
        STRIPE_SECRET_KEY: 'example',
        STRIPE_WEBHOOK_SECRET: secret,
      })
    );
    const payload = JSON.stringify({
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
    const timestamp = Math.floor(Date.now() / 1000);
    const digest = createHmac('sha256', secret)
      .update(timestamp + '.' + payload)
      .digest('hex');
    const signature = 't=' + timestamp + ',v1=' + digest;
    expect(() => gateway.parseWebhookEvent(Buffer.from(payload + ' '), signature)).toThrow();
    return gateway.parseWebhookEvent(Buffer.from(payload), signature);
  }

  it('uses the actual amount received, including a partial capture', () => {
    expect(parse(1500)).toMatchObject({ kind: 'PaymentConfirmed', amount: 1500, currency: 'usd' });
  });

  it('fails closed if Stripe omits the amount received', () => {
    expect(() => parse()).toThrow('valid received amount');
  });
});
