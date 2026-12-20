import { describe, expect, it, vi } from 'vitest';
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

describe('Stripe payment recovery', () => {
  const input = {
    orderId: 'order',
    existingIntentId: 'pi_original',
    amount: { amount: 2000n, currency: 'USD' as const },
    currency: 'USD' as const,
  };
  function fixture() {
    const gateway = new StripePaymentGateway(
      new ConfigService<AppConfig, true>({ STRIPE_SECRET_KEY: 'example' })
    );
    const intent = {
      id: input.existingIntentId,
      metadata: { orderId: input.orderId },
      amount: 2000,
      amount_received: 0,
      currency: 'usd',
      status: 'requires_payment_method',
      client_secret: 'fixture',
    };
    const retrieve = vi.fn().mockResolvedValue(intent);
    const create = vi.fn();
    Object.assign(gateway, { _stripe: { paymentIntents: { retrieve, create } } });
    return { gateway, intent, retrieve, create };
  }

  it.each([
    { status: 'processing' },
    { status: 'succeeded' },
    { status: 'requires_capture' },
    { status: 'requires_action' },
    { status: 'canceled' },
    { status: 'unrecognized' },
    { id: 'pi_different' },
    { amount: 1700 },
    { amount_received: 10 },
    { currency: 'cad' },
    { metadata: { orderId: 'another' } },
    { client_secret: null },
  ])('blocks an ambiguous intent %j on both recovery and retry', async (change) => {
    const { gateway, intent, create } = fixture();
    Object.assign(intent, change);
    expect(await gateway.readPaymentIntent(input)).toBeUndefined();
    await expect(gateway.createPaymentIntent(input)).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });

  it('never replaces a payment on retrieval failure', async () => {
    const { gateway, retrieve, create } = fixture();
    retrieve.mockRejectedValueOnce(new Error('timeout'));
    expect(await gateway.readPaymentIntent(input)).toBeUndefined();
    expect(await gateway.readPaymentIntent(input)).toMatchObject({
      paymentIntentId: 'pi_original',
    });
    expect(create).not.toHaveBeenCalled();
  });
});
