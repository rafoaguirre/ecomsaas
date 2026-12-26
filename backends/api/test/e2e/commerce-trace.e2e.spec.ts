import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import Stripe from 'stripe';
import { err, ok } from '@ecomsaas/domain';
import { PlaceOrder, ConfirmOrder } from '@ecomsaas/application/use-cases';
import { EmailJobHandlers } from '@ecomsaas/infrastructure/email';
import { InMemoryQueue } from '@ecomsaas/infrastructure/queue';
import { PAYMENT_REPOSITORY, WEBHOOK_EVENT_LOG } from '../../src/checkout/checkout.tokens';
import { StripePaymentGateway } from '../../src/checkout/stripe-payment.gateway';
import { ORDER_REPOSITORY } from '../../src/orders/order.tokens';
import { OrderEmailRelay } from '../../src/email/order-email-relay';
import { authHeader, createTestApp } from '../helpers';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('links concurrent private checkouts, verified webhook replay and the correct delivery without exposing inputs', async () => {
  const secret = randomUUID();
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', secret);
  vi.stubEnv('STRIPE_WEBHOOK_SECRET_FILE', '');
  const spoof = randomUUID();
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const lines = () =>
    log.mock.calls
      .map(([value]) => value)
      .filter(
        (line): line is string =>
          typeof line === 'string' && line.startsWith('{"type":"commerce.v1"')
      )
      .map((line) => JSON.parse(line));
  const confirmed = vi.fn().mockResolvedValue(ok({ payment: { status: 'PAID' } }));
  const seen = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const test = await createTestApp({
    customize: (b) =>
      b
        .overrideProvider(ORDER_REPOSITORY)
        .useValue({ findById: vi.fn().mockResolvedValue(err(new Error('missing'))) })
        .overrideProvider(PlaceOrder)
        .useValue({
          execute: vi.fn(async (input) =>
            ok({
              ...input,
              id: input.checkoutId,
              createdAt: new Date(),
              status: 'PLACED',
              payment: { status: 'PENDING' },
              total: { amount: 100n, currency: 'CAD' },
            })
          ),
        })
        .overrideProvider(PAYMENT_REPOSITORY)
        .useValue({ attachIntent: vi.fn() })
        .overrideProvider(ConfirmOrder)
        .useValue({ execute: confirmed })
        .overrideProvider(WEBHOOK_EVENT_LOG)
        .useValue({ isDuplicate: seen, record: vi.fn() }),
  });
  try {
    const gateway = test.app.get(StripePaymentGateway);
    // Keep the real gateway, including its metadata checks and signature parser.
    const create = vi.fn(async ({ amount, currency, metadata }) => ({
      id: 'intent-' + randomUUID(),
      amount,
      currency,
      metadata,
      status: 'requires_payment_method',
      client_secret: 'private-payment-token',
      amount_received: 0,
      amount_capturable: 0,
    }));
    Object.assign(gateway, { _stripe: { paymentIntents: { create }, webhooks: Stripe.webhooks } });
    await test.app.listen(0, '127.0.0.1');
    const api = request(test.app.getHttpServer());
    const attemptId = randomUUID();
    const checkout = () =>
      api
        .post('/api/v1/stores/' + randomUUID() + '/checkout')
        .set('Authorization', authHeader(randomUUID(), { role: 'Customer' }))
        .set('X-Request-Id', spoof)
        .send({
          attemptId,
          items: [{ productId: randomUUID(), quantity: 1 }],
          payment: { method: 'STRIPE' },
          fulfillment: {
            type: 'SHIPPING',
            recipientName: 'Private Buyer',
            address: {
              street: 'Private Street',
              city: 'City',
              province: 'NS',
              country: 'CA',
              postalCode: 'A1A 1A1',
            },
          },
        })
        .expect(201);
    const [one, two] = await Promise.all([checkout(), checkout()]);
    const lookup = (res: request.Response) =>
      lines().find(
        (e) =>
          e.requestId === res.headers['x-request-id'] &&
          e.stage === 'checkout.create' &&
          e.outcome === 'ready'
      );
    const first = lookup(one),
      second = lookup(two);
    expect(first.requestId).toBeTruthy();
    expect(first.requestId).not.toBe(second.requestId);
    expect(first.order).not.toBe(second.order);
    expect(first.attempt).not.toBe(second.attempt);
    expect(first.order).toMatch(/^[0-9a-f]{32}$/);
    expect(first.intent).toBeTruthy();
    expect(create).toHaveBeenCalledTimes(2);
    expect(lines()).toContainEqual(
      expect.objectContaining({
        stage: 'payment.create',
        outcome: 'ready',
        requestId: first.requestId,
        order: first.order,
        intent: first.intent,
      })
    );

    const payload = JSON.stringify({
      type: 'payment_intent.succeeded',
      id: 'fixture-provider-event',
      data: {
        object: {
          id: one.body.paymentIntentId,
          metadata: { orderId: one.body.orderId },
          amount_received: 100,
          currency: 'cad',
        },
      },
    });
    const signature = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret,
      scheme: 'v1',
      timestamp: Math.floor(Date.now() / 1000),
      signature: '',
      cryptoProvider: Stripe.createNodeCryptoProvider(),
    });
    const deliver = (value: string) =>
      api
        .post('/api/v1/webhooks/stripe')
        .set('Content-Type', 'application/json')
        .set('stripe-signature', value)
        .send(payload);
    const invalid = await deliver('private-invalid-signature')
      .query({ code: 'private-query' })
      .expect(500);
    expect(JSON.stringify(invalid.body)).not.toContain('private-');
    expect(lines()).toContainEqual(
      expect.objectContaining({
        stage: 'http',
        outcome: 'error',
        status: 500,
        requestId: invalid.headers['x-request-id'],
      })
    );
    expect(seen).not.toHaveBeenCalled();
    await deliver(signature).expect(200);
    await deliver(signature).expect(200);
    expect(confirmed).toHaveBeenCalledOnce();
    const webhooks = lines().filter(
      (e) => e.stage === 'payment.webhook' && e.outcome !== 'started'
    );
    expect(webhooks.map((e) => e.outcome)).toEqual(['rejected', 'confirmed', 'duplicate']);
    expect(webhooks[0].order).toBeUndefined();
    expect(webhooks[1]).toMatchObject({
      order: first.order,
      intent: first.intent,
      webhook: expect.any(String),
    });
    expect(webhooks[2].webhook).toBe(webhooks[1].webhook);

    // An unauthorized request must not create a trace for the supplied target.
    const denied = await api
      .post('/api/v1/stores/' + randomUUID() + '/checkout/' + one.body.orderId + '/recover')
      .send({})
      .expect(401);
    const deniedEvents = lines().filter((e) => e.requestId === denied.headers['x-request-id']);
    expect(deniedEvents).toEqual([
      expect.objectContaining({ stage: 'http', outcome: 'rejected', status: 401 }),
    ]);
    expect(deniedEvents[0]).not.toHaveProperty('order');

    const jobs = new InMemoryQueue();
    const send = vi.fn().mockResolvedValue({ messageId: 'private-receipt' });
    new EmailJobHandlers(
      { send, sendBatch: vi.fn() },
      jobs,
      {
        claim: vi.fn().mockResolvedValue({ status: 'claimed', leaseToken: 'private-lease' }),
        markDelivered: vi.fn(),
        markFailed: vi.fn(),
      },
      { log: vi.fn() }
    ).register();
    const batch = [one, two].map((_, i) => ({
      idempotencyKey: 'order-event-' + (i + 1),
      customerEmail: 'buyer@example.test',
      customerName: 'Private Buyer',
      orderRef: 'SAME-REFERENCE',
      previousStatus: 'PLACED',
      newStatus: 'CONFIRMED',
    }));
    const query = {
      select: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      abortSignal: vi.fn().mockResolvedValue({
        data: [
          { event_id: 2, order_id: two.body.orderId },
          { event_id: 1, order_id: one.body.orderId },
        ],
      }),
    };
    const db = { rpc: () => ({ abortSignal: async () => ({ data: batch }) }), from: () => query };
    await new OrderEmailRelay(db as never, jobs).flush();
    expect(query.in).toHaveBeenCalledExactlyOnceWith('event_id', ['1', '2']);
    expect(send).toHaveBeenCalledTimes(2);
    const events = lines();
    for (const trace of [first, second]) {
      const link = events.find((e) => e.stage === 'notification.link' && e.order === trace.order);
      const dispatch = events.find(
        (e) =>
          e.stage === 'notification.dispatch' &&
          e.outcome === 'queued' &&
          e.notification === link.notification
      );
      expect(dispatch.emailJob).toMatch(/^[0-9a-f]{32}$/);
      expect(events).toContainEqual(
        expect.objectContaining({
          stage: 'notification.delivery',
          outcome: 'sent',
          attemptNumber: 1,
          notification: link.notification,
          emailJob: dispatch.emailJob,
        })
      );
      expect(events).toContainEqual(
        expect.objectContaining({ stage: 'http', status: 201, requestId: trace.requestId })
      );
    }
    const output = JSON.stringify(log.mock.calls);
    for (const input of [
      spoof,
      secret,
      signature,
      attemptId,
      one.body.orderId,
      two.body.orderId,
      one.body.paymentIntentId,
      'fixture-provider-event',
      'private-',
      'Private Buyer',
      'Private Street',
      'buyer@example.test',
      'SAME-REFERENCE',
      'order-event-',
      'Bearer ',
    ]) {
      expect(output).not.toContain(input);
    }
  } finally {
    await test.close();
  }
});
