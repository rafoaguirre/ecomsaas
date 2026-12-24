import { createHash } from 'node:crypto';
import { PAYMENT_GATEWAY } from '../../src/checkout/checkout.tokens';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { PersistedOrderRow } from '@ecomsaas/infrastructure/database';
import { authHeader, createTestApp, type TestApp } from '../helpers';

const orderId = crypto.randomUUID();
const buyerId = crypto.randomUUID();
const money = {
  subtotal_amount: '1250',
  subtotal_currency: 'CAD',
  total_amount: '1250',
  total_currency: 'CAD',
  discount_amount: null,
  discount_currency: null,
};
const row = {
  ...money,
  id: orderId,
  user_id: buyerId,
  store_id: crypto.randomUUID(),
  reference_id: 'ORD-000001',
  status: 'CONFIRMED',
  tax_amount: null,
  tax_currency: null,
  delivery_fee_amount: null,
  delivery_fee_currency: null,
  payment: {
    method: 'STRIPE',
    provider: 'stripe',
    providerPaymentId: 'intent-fixture',
    status: 'PAID',
    amount_value: '1250',
    amount_currency: 'CAD',
  },
  fulfillment: { type: 'SHIPPING', recipientName: 'Gift recipient' },
  order_items: [
    {
      ...money,
      id: crypto.randomUUID(),
      order_id: orderId,
      product_id: crypto.randomUUID(),
      product_name: 'Coffee',
      quantity: 1,
      unit_price_amount: '1250',
      unit_price_currency: 'CAD',
      variant_id: null,
      variant_name: null,
      metadata: {},
    },
  ],
  notes: [],
  metadata: {},
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
} satisfies PersistedOrderRow;

describe('Paid order reads', () => {
  let test: TestApp;
  beforeAll(async () => {
    test = await createTestApp();
  });
  afterAll(async () => {
    await test?.close();
  });
  beforeEach(() => {
    vi.clearAllMocks();
  });
  function read(id = buyerId) {
    return request(test.app.getHttpServer())
      .get('/api/v1/orders/' + orderId)
      .set('Authorization', authHeader(id, { role: 'Customer' }));
  }
  const recoveryPath = '/api/v1/stores/' + row.store_id + '/checkout/' + orderId + '/recover';
  const recovery = {
    mode: 'resume',
    amount: '1250',
    currency: 'CAD',
    fingerprint: 'a'.repeat(64),
    paymentIntentId: 'pi_fixture',
  };

  it('recovers a catalog-blocked attempt without returning a payment receipt or order data', async () => {
    const attemptId = crypto.randomUUID();
    const productId = crypto.randomUUID();
    const path = '/api/v1/stores/' + row.store_id + '/checkout';
    const auth = authHeader(buyerId, { role: 'Customer' });
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
    Object.assign(test.supabaseClient, { rpc });
    const q = test.supabaseClient.__queryBuilder;
    q.maybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    const denied = await request(test.app.getHttpServer())
      .post(path)
      .set('Authorization', auth)
      .send({
        attemptId,
        items: [{ productId, quantity: 2 }],
        payment: { method: 'STRIPE' },
        fulfillment: {
          type: 'SHIPPING',
          recipientName: 'Buyer',
          address: {
            street: 'Street',
            city: 'City',
            province: 'NS',
            country: 'CA',
            postalCode: 'A1A 1A1',
          },
        },
      })
      .expect(409);
    expect(denied.body.details).toEqual({ reason: 'CHECKOUT_CONFLICT' });
    expect(JSON.stringify(denied.body)).not.toContain(orderId);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('record_shipping_conflict', {
      p_attempt: expect.any(String),
      p_buyer: buyerId,
      p_store: row.store_id,
      p_items: [{ product_id: productId, quantity: 2 }],
    });
    const placement = rpc.mock.calls[0]![1].p_attempt;
    expect(placement).not.toBe(attemptId);
    const lookup = () => request(test.app.getHttpServer()).get(path + '/' + attemptId);
    await lookup().expect(401);
    const load = (record: typeof row) => {
      q.maybeSingle
        .mockResolvedValueOnce({ data: null, error: null })
        .mockResolvedValueOnce({ data: { existing_order_id: orderId }, error: null })
        .mockResolvedValueOnce({
          data: { ...record, metadata: { paymentSetup: 'started' } },
          error: null,
        });
      return lookup().set('Authorization', auth);
    };
    const result = await load(row).expect(200);
    expect(result.body).toEqual({ conflictOrderId: orderId });
    expect(result.headers['cache-control']).toBe('private, no-store');
    expect(q.eq).toHaveBeenCalledWith('attempt_order_id', placement);
    expect(q.eq).toHaveBeenCalledWith('buyer_id', buyerId);
    expect(q.eq).toHaveBeenCalledWith('store_id', row.store_id);
    await load({ ...row, user_id: crypto.randomUUID() }).expect(404);
    await load({ ...row, store_id: crypto.randomUUID() }).expect(404);
    expect(rpc).toHaveBeenCalledOnce();
  });

  it('binds cancellation to the authenticated buyer, never a caller-supplied phase or identity', async () => {
    const path = recoveryPath.replace('/recover', '/cancel');
    const { amount, currency, paymentIntentId, fingerprint } = recovery;
    const snapshot = { amount, currency, paymentIntentId, fingerprint };
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: 'missing' })
      .mockResolvedValueOnce({ data: 'verify' });
    Object.assign(test.supabaseClient, { rpc });
    const cancel = () => request(test.app.getHttpServer()).post(path);
    const buyer = () => cancel().set('Authorization', authHeader(buyerId, { role: 'Customer' }));
    await cancel().send(snapshot).expect(401);
    await buyer()
      .send({ ...snapshot, userId: buyerId, p_step: 'finish' })
      .expect(400);
    expect(rpc).not.toHaveBeenCalled();
    await buyer().send(snapshot).expect(404);
    expect(rpc).toHaveBeenCalledWith('buyer_checkout_cancellation', {
      p_user_id: buyerId,
      p_order_id: orderId,
      p_store_id: row.store_id,
      p_fingerprint: fingerprint,
      p_intent: paymentIntentId,
      p_amount: amount,
      p_currency: currency,
      p_step: 'inspect',
    });
    const res = await buyer().send(snapshot).expect(200);
    expect(res.body).toEqual({ kind: 'verify' });
    expect(res.headers['cache-control']).toContain('no-store');
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('requires authentication and rejects injected recovery fields', async () => {
    await request(test.app.getHttpServer()).post(recoveryPath).send(recovery).expect(401);
    await request(test.app.getHttpServer())
      .post(recoveryPath)
      .set('Authorization', authHeader(buyerId, { role: 'Customer' }))
      .send({ ...recovery, userId: buyerId })
      .expect(400);
    expect(test.supabaseClient.from).not.toHaveBeenCalled();
  });

  it('hides another buyer’s reservation and never reopens a paid checkout', async () => {
    const recover = (id: string) => {
      test.supabaseClient.__queryBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          ...row,
          metadata: { paymentSetup: 'started', fingerprint: recovery.fingerprint },
          payment: { ...row.payment, providerPaymentId: recovery.paymentIntentId },
        },
        error: null,
      });
      return request(test.app.getHttpServer())
        .post(recoveryPath)
        .set('Authorization', authHeader(id, { role: 'Customer' }))
        .send(recovery);
    };
    await recover(crypto.randomUUID()).expect(404);
    const result = await recover(buyerId).expect(201);
    expect(result.headers['cache-control']).toBe('private, no-store');
    expect(result.body).toEqual({ kind: 'verify' });
  });

  function loadOrder() {
    const q = test.supabaseClient.__queryBuilder;
    q.maybeSingle
      .mockResolvedValueOnce({ data: row, error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    return q;
  }
  it.each([
    ['', 'Customer'],
    ['   ', 'Customer'],
    ['  Alex  ', 'Alex'],
    [null, 'Customer'],
  ])('renders an owned paid order with profile name %j', async (name, expected) => {
    const q = loadOrder();
    q.maybeSingle.mockResolvedValueOnce({
      data: name === null ? null : { id: buyerId, email: 'buyer@example.test', full_name: name },
      error: null,
    });
    const res = await read().expect(200);
    expect(res.body).toMatchObject({
      id: orderId,
      userId: buyerId,
      referenceId: row.reference_id,
      status: 'CONFIRMED',
      customerName: expected,
      payment: { status: 'PAID', providerPaymentId: 'intent-fixture' },
      items: [{ quantity: 1 }],
      fulfillment: { recipientName: 'Gift recipient' },
    });
    expect(q.select).toHaveBeenLastCalledWith('full_name');
    expect(q.eq).toHaveBeenLastCalledWith('id', buyerId);
    expect(q.upsert).not.toHaveBeenCalled();
  });
  it.each(['response', 'transport'])(
    'keeps receipts readable on optional profile %s failure',
    async (kind) => {
      const q = loadOrder();
      if (kind === 'response')
        q.maybeSingle.mockResolvedValueOnce({
          error: { message: 'private database details' },
          data: null,
        });
      else q.maybeSingle.mockRejectedValueOnce(new Error('private transport details'));
      const res = await read().expect(200);
      expect(res.body.customerName).toBe('Customer');
      expect(res.body.payment.status).toBe('PAID');
      expect(res.text).not.toContain('private');
    }
  );
  it('denies another buyer before reading any profile', async () => {
    test.supabaseClient.__queryBuilder.maybeSingle.mockResolvedValueOnce({
      data: row,
      error: null,
    });
    await read(crypto.randomUUID()).expect(403);
    expect(test.supabaseClient.from.mock.calls).toEqual([['orders']]);
  });
  it('still returns 404 when the order itself is missing', async () => {
    test.supabaseClient.__queryBuilder.maybeSingle.mockResolvedValueOnce({
      data: null,
      error: null,
    });
    await read().expect(404);
    expect(test.supabaseClient.from.mock.calls).toEqual([['orders']]);
  });
});

describe('Private shipping correction', () => {
  const recoveryPath = '/api/v1/stores/' + row.store_id + '/checkout/' + orderId + '/recover';
  const address = {
    street: 'Street',
    city: 'City',
    province: 'NS',
    country: 'CA',
    postalCode: 'A1A 1A1',
  };
  const fulfillment = { type: 'SHIPPING', recipientName: 'Buyer', address };
  const hash = (street: string) =>
    createHash('sha256')
      .update(
        JSON.stringify({
          items: row.order_items.map((i) => ({ productId: i.product_id, quantity: i.quantity })),
          payment: { method: 'STRIPE' },
          fulfillment: { ...fulfillment, address: { ...address, street } },
        })
      )
      .digest('hex');
  const recovery = {
    amount: '1250',
    currency: 'CAD',
    fingerprint: hash('Street'),
    paymentIntentId: 'pi_fixture',
  };
  const shipping = {
    ...recovery,
    mode: 'shipping',
    recipientName: 'Buyer',
    address: { ...address, street: 'New Street' },
  };
  const inspectCancellation = vi.fn().mockResolvedValue('unpaid');
  let test: TestApp;
  beforeAll(async () => {
    test = await createTestApp({
      customize: (b) =>
        b.overrideProvider(PAYMENT_GATEWAY).useValue({ provider: 'stripe', inspectCancellation }),
    });
  });
  afterAll(async () => test?.close());
  const save = () => request(test.app.getHttpServer()).post(recoveryPath);
  it('validates shipping strictly and does not accept a new payment identity or order contents', async () => {
    await save().send(shipping).expect(401);
    await save()
      .set('Authorization', authHeader(buyerId, { role: 'Vendor' }))
      .send(shipping)
      .expect(403);
    for (const change of [
      { recipientName: ' ' },
      { address: { ...address, city: ' ' } },
      { address: { ...address, street2: 'unexpected' } },
      { items: [] },
      { userId: buyerId },
      { address: { ...address, street: 'x'.repeat(161) } },
    ]) {
      await save()
        .set('Authorization', authHeader(buyerId, { role: 'Customer' }))
        .send({ ...shipping, ...change })
        .expect(400);
    }
    expect(test.supabaseClient.from).not.toHaveBeenCalled();
  });

  it('updates the original address with an authenticated, server-computed snapshot', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 'updated' });
    Object.assign(test.supabaseClient, { rpc });
    const submit = (id: string) => {
      test.supabaseClient.__queryBuilder.maybeSingle.mockResolvedValueOnce({
        data: {
          ...row,
          status: 'PLACED',
          fulfillment,
          payment: {
            ...row.payment,
            providerPaymentId: recovery.paymentIntentId,
            status: 'PENDING',
          },
          metadata: { paymentSetup: 'started', fingerprint: recovery.fingerprint },
        },
        error: null,
      });
      return save()
        .set('Authorization', authHeader(id, { role: 'Customer' }))
        .send(shipping);
    };
    await submit(crypto.randomUUID()).expect(404);
    expect(inspectCancellation).not.toHaveBeenCalled();
    const res = await submit(buyerId).expect(201);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body).toEqual({ kind: 'updated', fingerprint: hash('New Street') });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('correct_checkout_shipping', {
      p_order_id: orderId,
      p_user_id: buyerId,
      p_store_id: row.store_id,
      p_amount: recovery.amount,
      p_currency: recovery.currency,
      p_fingerprint: recovery.fingerprint,
      p_next_fingerprint: hash('New Street'),
      p_intent: recovery.paymentIntentId,
      p_original: { address, recipientName: 'Buyer' },
      p_replacement: { address: shipping.address, recipientName: 'Buyer' },
    });
  });
});
