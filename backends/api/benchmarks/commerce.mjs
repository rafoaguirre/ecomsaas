import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import { id, localClient, seed } from './database.mjs';
import { countCall, measure } from './measure.mjs';

// Use the API build's CommonJS exports. Never bootstrap Nest, load application
// configuration or construct an external client.
const require = createRequire(import.meta.url);
const { ListOrders, PlaceOrder } = require('@ecomsaas/application/use-cases');
const { CheckoutRequestSchema } = require('@ecomsaas/validation/schemas');
const { CheckoutService } = require('../dist/src/checkout/checkout.service');
const { OrdersService } = require('../dist/src/orders/orders.service');
const { OwnershipVerifier } = require('../dist/src/common/authorization/ownership-verifier');
const {
  SupabaseOrderRepository,
} = require('../dist/src/orders/repositories/supabase-order.repository');
const { SupabasePaymentRepository } = require('../dist/src/checkout/supabase-payment.repository');
const {
  SupabaseStoreRepository,
} = require('../dist/src/stores/repositories/supabase-store.repository');
const {
  SupabaseProductRepository,
} = require('../dist/src/products/repositories/supabase-product.repository');
const {
  SupabaseVendorProfileRepository,
} = require('../dist/src/vendors/repositories/supabase-vendor-profile.repository');

const plan = { warmup: 12, iterations: 100, concurrency: [1, 4] };
const pageSize = 20;
const amount = { amount: '3250', currency: 'CAD' };

function services(db) {
  const client = localClient(db);
  const orders = new SupabaseOrderRepository(client);
  const stores = new SupabaseStoreRepository(client);
  const ownership = new OwnershipVerifier(stores, new SupabaseVendorProfileRepository(client));
  let nextItem = 0;
  const place = new PlaceOrder(orders, new SupabaseProductRepository(client), stores, {
    generate: () => id(8, nextItem++),
  });
  const intents = new Map();
  const gateway = {
    provider: 'stripe',
    async createPaymentIntent({ orderId, existingIntentId, amount: total }) {
      countCall('provider');
      assert.equal(total.amount, 3250n);
      assert.equal(total.currency, 'CAD');
      assert.equal(existingIntentId, intents.get(orderId));
      const paymentIntentId = 'local-' + orderId;
      intents.set(orderId, paymentIntentId);
      return { paymentIntentId, providerData: {} };
    },
  };
  return {
    checkout: new CheckoutService(
      place,
      null,
      orders,
      gateway,
      null,
      new SupabasePaymentRepository(client),
      null
    ),
    lists: new OrdersService(
      place,
      null,
      new ListOrders(orders),
      null,
      orders,
      stores,
      null,
      ownership
    ),
  };
}

function history(lists, vendor, offset) {
  const total = vendor ? 500 : 50;
  return {
    budget: { p95Ms: 100, database: vendor ? 3 : 1, provider: 0 },
    invoke(index) {
      const page = { offset, limit: pageSize };
      // Fresh user object per invocation so the ownership cache is request-local.
      return vendor
        ? lists.listForStore(id(3, index % 2), { id: id(1, index % 2), role: 'Vendor' }, page)
        : lists.listForCustomer({ id: id(2, index % 20), role: 'Customer' }, page);
    },
    verify(result, index) {
      assert.equal(result.totalCount, total);
      assert.equal(result.hasMore, offset + pageSize < total);
      assert.equal(result.orders.length, pageSize);
      const stride = vendor ? 2 : 20;
      for (const [position, order] of result.orders.entries()) {
        const sequence = (total - 1 - offset - position) * stride + (index % stride);
        assert.equal(order.id, id(5, sequence));
        assert.equal(order.itemCount, 3);
        assert.deepEqual(order.total, amount);
      }
    },
  };
}

function purchase(checkout, sessions, resume) {
  return {
    budget: { p95Ms: resume ? 100 : 150, database: resume ? 2 : 5, provider: 1 },
    invoke(index) {
      const store = index % 2;
      const body = CheckoutRequestSchema.parse({
        attemptId: id(9, index),
        items: [
          { productId: id(4, 2 * store), quantity: 2 },
          { productId: id(4, 2 * store + 1), quantity: 1 },
        ],
        payment: { method: 'STRIPE' },
        fulfillment: {
          type: 'SHIPPING',
          recipientName: 'Demo Buyer',
          address: {
            street: '12 Sample Street',
            city: 'Demo',
            province: 'PE',
            country: 'CA',
            postalCode: 'C1A 1A1',
          },
        },
      });
      const original = resume ? sessions[index].orderId : undefined;
      return checkout.createCheckoutSession(
        body,
        id(3, store),
        { id: id(7, index), role: 'Customer' },
        original
      );
    },
    verify(result, index) {
      assert.equal(result.amount, amount.amount);
      assert.equal(result.currency, amount.currency);
      assert.ok(result.orderId);
      assert.equal(result.paymentIntentId, 'local-' + result.orderId);
      if (resume) assert.deepEqual(result, sessions[index]);
      else sessions[index] = result;
    },
  };
}

async function checkState(db, n) {
  // Audit outside timing. Replays must preserve the original stock and ledger.
  const {
    rows: [row],
  } = await db.query(`
    select (select count(*)::int from public.orders) as orders,
           (select count(*)::int from public.order_items) as lines,
           (select count(*)::int from public.order_inventory_reservations) as reservations,
           (select count(*)::int from public.payments) as payments,
           (select count(distinct order_id)::int from public.payments
            where status='INITIATED' and provider_payment_id='local-' || order_id::text) as intents,
           (select array_agg((inventory->>'quantity')::int order by id) from public.products) as stock`);
  const remaining = (buyers) => [1000 - 2 * buyers, 1000 - buyers];
  return isDeepStrictEqual(row, {
    orders: 1000 + n,
    lines: 2000 + 2 * n,
    reservations: 2 * n,
    payments: n,
    intents: n,
    stock: [...remaining(Math.ceil(n / 2)), ...remaining(Math.floor(n / 2))],
  });
}

async function runProfile({ concurrency, warmup, iterations }) {
  const db = new PGlite();
  try {
    await seed(db, warmup + iterations);
    const { checkout, lists } = services(db);
    const sessions = [];
    const scenarios = {
      buyerFirst: history(lists, false, 0),
      vendorFirst: history(lists, true, 0),
      vendorLast: history(lists, true, 480),
      checkout: purchase(checkout, sessions, false),
      resume: purchase(checkout, sessions, true),
    };
    const results = {};
    for (const [name, scenario] of Object.entries(scenarios)) {
      results[name] = await measure(scenario, { concurrency, warmup, iterations });
    }
    const stateValid = await checkState(db, warmup + iterations);
    return { concurrency, results, stateValid };
  } finally {
    await db.close();
  }
}

export async function benchmark() {
  const profiles = [];
  for (const concurrency of plan.concurrency) {
    profiles.push(await runProfile({ ...plan, concurrency }));
  }
  return {
    version: 1,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    dataset: {
      stores: 2,
      products: 4,
      historyBuyers: 20,
      historyOrders: 1000,
      linesPerOrder: 2,
      pageSize,
      checkoutBuyers: plan.warmup + plan.iterations,
    },
    plan,
    profiles,
    passed: profiles.every(
      (p) => p.stateValid && Object.values(p.results).every((r) => !r.breaches.length)
    ),
  };
}
