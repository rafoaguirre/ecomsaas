import { OrderModel, PaymentMethod, PaymentStatus, ok } from '@ecomsaas/domain';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SupabaseOrderRepository } from '../../src/orders/repositories/supabase-order.repository';
import { STORE_REPOSITORY } from '../../src/stores/store.tokens';
import { CUSTOMER_NAME_READER } from '../../src/users/user.tokens';
import { VENDOR_PROFILE_REPOSITORY } from '../../src/vendors/vendor.tokens';
import {
  authHeader,
  buildStore,
  buildVendorProfile,
  createTestApp,
  type TestApp,
} from '../helpers';

function shop() {
  const vendor = buildVendorProfile({ id: crypto.randomUUID(), userId: crypto.randomUUID() });
  const store = buildStore({ id: crypto.randomUUID(), vendorProfileId: vendor.id });
  const amount = { amount: 1250n, currency: 'CAD' as const };
  const order = OrderModel.create({
    id: crypto.randomUUID(),
    storeId: store.id,
    userId: crypto.randomUUID(),
    referenceId: 'ORD-000001',
    items: [
      {
        id: crypto.randomUUID(),
        productId: crypto.randomUUID(),
        productName: 'Tea',
        quantity: 1,
        unitPrice: amount,
        subtotal: amount,
        total: amount,
      },
    ],
    payment: { amount, method: PaymentMethod.Stripe, status: PaymentStatus.Paid },
  }).confirm();
  return {
    vendor,
    store,
    order,
    seller: authHeader(vendor.userId, { role: 'Vendor' }),
    customer: authHeader(order.userId, { role: 'Customer' }),
  };
}

describe('Order ownership at the API boundary', () => {
  const a = shop();
  const b = shop();
  const shops = [a, b];
  let app: TestApp;
  // Like the service-role adapter, these ports allow reads and writes by ID
  // across both stores. Only the real guards and ownership checks restrict access.
  const records = new Map<string, OrderModel>();
  const save = vi.fn(async (order: OrderModel) => {
    records.set(order.id, order);
    return ok(order);
  });
  const list = (match: (o: OrderModel) => boolean) => {
    const data = Array.from(records.values()).filter(match);
    return { data, total: data.length };
  };
  const listStore = vi.fn(async (id: string) => list((o) => o.storeId === id));
  const customerName = vi.fn(async () => 'Fixture buyer');

  beforeEach(async () => {
    vi.clearAllMocks();
    records.clear();
    for (const { order } of shops) records.set(order.id, order);
    app = await createTestApp({
      customize: (builder) =>
        builder
          .overrideProvider(SupabaseOrderRepository)
          .useValue({
            findById: async (id: string) => ok(records.get(id)),
            findByUserId: async (id: string) => list((o) => o.userId === id),
            findByStoreId: listStore,
            save,
          })
          .overrideProvider(STORE_REPOSITORY)
          .useValue({
            findById: async (id: string) => ok(shops.find((s) => s.store.id === id)?.store),
          })
          .overrideProvider(VENDOR_PROFILE_REPOSITORY)
          .useValue({
            findByUserId: async (id: string) =>
              ok(shops.find((s) => s.vendor.userId === id)?.vendor),
          })
          .overrideProvider(CUSTOMER_NAME_READER)
          .useValue({ findDisplayName: customerName }),
    });
    await app.app.listen(0, '127.0.0.1');
  });
  afterEach(async () => {
    await app?.close();
  });

  const get = (path: string, actor: string) =>
    request(app.app.getHttpServer())
      .get('/api/v1/' + path)
      .set('Authorization', actor);
  const update = (id: string, actor: string) =>
    request(app.app.getHttpServer())
      .put('/api/v1/orders/' + id + '/status')
      .set('Authorization', actor)
      .send({ status: 'PROCESSING' });

  it('scopes buyer and vendor lists even when order references match', async () => {
    await get('stores/' + b.store.id + '/orders', a.seller).expect(403);
    expect(listStore).not.toHaveBeenCalled();
    for (const { store, order, seller, customer } of shops) {
      const buyerPage = await get('orders', customer).expect(200);
      const vendorPage = await get('stores/' + store.id + '/orders', seller).expect(200);
      for (const page of [buyerPage, vendorPage]) {
        expect(page.body.totalCount).toBe(1);
        expect(page.body.orders).toEqual([expect.objectContaining({ id: order.id })]);
      }
    }
  });

  it('denies foreign detail before buyer enrichment and allows both rightful readers', async () => {
    const path = 'orders/' + b.order.id;
    for (const actor of [a.customer, a.seller]) {
      const denied = await get(path, actor).expect(403);
      expect(denied.text).not.toContain(b.order.userId);
      expect(denied.text).not.toContain(b.order.referenceId);
    }
    expect(customerName).not.toHaveBeenCalled();
    for (const actor of [b.customer, b.seller]) {
      const allowed = await get(path, actor).expect(200);
      expect(allowed.body).toMatchObject({
        id: b.order.id,
        userId: b.order.userId,
        storeId: b.store.id,
      });
    }
  });

  it('keeps fulfillment unchanged on denial and saves once for the owning vendor', async () => {
    await update(b.order.id, a.seller).expect(403);
    await update(b.order.id, b.customer).expect(403);
    expect(save).not.toHaveBeenCalled();
    expect(customerName).not.toHaveBeenCalled();
    const unchanged = await get('orders/' + b.order.id, b.customer).expect(200);
    expect(unchanged.body.status).toBe('CONFIRMED');
    await update(b.order.id, b.seller).expect(200);
    expect(save).toHaveBeenCalledTimes(1);
    expect(records.get(b.order.id)?.status).toBe('PROCESSING');
    expect(records.get(a.order.id)?.status).toBe('CONFIRMED');
  });
});
