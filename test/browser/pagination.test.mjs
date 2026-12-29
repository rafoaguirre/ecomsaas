import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { openAccount } from './web-fixture.mjs';

function slicePage(rows, params) {
  const start = Number(params.get('offset'));
  const limit = Number(params.get('limit') ?? rows.length);
  return rows.slice(start, start + limit);
}

async function roundTrip(page, prefix, size, { open, back }) {
  const second = new URL(page.url());
  second.searchParams.set('offset', String(size));
  // A streamed route can briefly contain a hidden copy during hydration.
  const row = (index) => page.getByText(prefix + index, { exact: true }).filter({ visible: true });
  const last = row(size);
  const extra = row(size + 1);
  const next = page.getByRole('link', { name: /Next/ });
  await last.waitFor();
  assert.equal(await extra.count(), 0);
  await next.click();
  await page.waitForURL(second.href);
  await extra.waitFor();
  assert.equal(await last.count(), 0);
  assert.equal(await next.count(), 0);

  await open.click();
  await back.waitFor();
  assert.equal(new URL(page.url()).search, second.search);
  await back.click();
  await page.waitForURL(second.href);
  await extra.waitFor();

  await page.getByRole('link', { name: /Previous/ }).click();
  await last.waitFor();
  assert.equal(await extra.count(), 0);
}

for (const client of ['storefront', 'vendor']) {
  test(client + ' order history reaches order 101 and preserves filters', async (t) => {
    const store = client === 'vendor' ? { id: randomUUID(), name: 'Tea', slug: 'tea' } : undefined;
    const orders = Array.from({ length: 101 }, (_, index) => ({
      id: randomUUID(),
      reference_id: 'ORD-' + (index + 1),
      status: 'PLACED',
      payment_status: 'PENDING',
      payment_method: 'CASH',
      created_at: '2025-01-01T00:00:00Z',
      total_amount: 500,
      total_currency: 'CAD',
      recipient: 'Test Buyer',
      store_name: 'Tea',
    }));
    function handle(req, { pathname, searchParams }, send, user) {
      if (pathname !== '/rest/v1/orders') return send({}, 404);
      const scoped = store
        ? searchParams.get('store_id') === 'eq.' + store.id
        : searchParams.get('user_id') === 'eq.' + user.id;
      if (!scoped) return send([]);
      const id = searchParams.get('id');
      if (id) {
        const order = orders.find((row) => 'eq.' + row.id === id);
        if (!order) return send([]);
        return send([
          {
            ...order,
            updated_at: order.created_at,
            subtotal_amount: order.total_amount,
            subtotal_currency: order.total_currency,
            payment: { method: order.payment_method, status: order.payment_status },
            fulfillment: { type: 'PICKUP', recipientName: order.recipient },
            buyer_store: { name: order.store_name },
            order_items: [
              {
                id: randomUUID(),
                product_name: 'Tea',
                quantity: 1,
                unit_price_amount: order.total_amount,
                unit_price_currency: order.total_currency,
                total_amount: order.total_amount,
                total_currency: order.total_currency,
              },
            ],
          },
        ]);
      }
      if (store && searchParams.get('status') !== 'eq.PLACED') return send([]);
      send(slicePage(orders, searchParams));
    }
    const { origin, page } = await openAccount(t, client, handle, { store });
    await page.goto(origin + (store ? '/dashboard/orders?status=PLACED' : '/orders'));
    // Buyer history streams before the authenticated layout is interactive.
    // Wait for the header to finish resolving the browser session before clicking.
    if (client === 'storefront')
      await page.getByRole('button', { name: /^Shopping cart,/ }).waitFor();
    await roundTrip(page, 'ORD-', 100, {
      open: page.getByRole('link', { name: /ORD-101/ }),
      back: page.getByRole('link', { name: 'Back to Orders' }),
    });
    if (store) assert.equal(new URL(page.url()).searchParams.get('status'), 'PLACED');
  });

  test(client + ' catalog reaches product 21 and returns to the first page', async (t) => {
    const store = {
      id: randomUUID(),
      name: 'Tea',
      slug: 'tea',
      isActive: true,
      storeType: 'GENERAL',
      createdAt: '2025-01-01T00:00:00Z',
    };
    const products = Array.from({ length: 21 }, (_, index) => ({
      id: randomUUID(),
      name: 'Tea ' + (index + 1),
      slug: 'tea-' + (index + 1),
      availability: 'AVAILABLE',
      images: [],
      tags: [],
      ...(client === 'vendor'
        ? {
            store_id: store.id,
            price_amount: 500,
            price_currency: 'CAD',
            is_active: true,
            inventory: null,
            description: null,
            updated_at: '2025-01-01T00:00:00Z',
          }
        : { storeId: store.id, price: { amount: '500', currency: 'CAD' } }),
    }));
    let unavailable = false;
    function handle(req, { pathname, searchParams }, send) {
      if (unavailable) return send({}, 503);
      if (pathname === '/api/v1/stores/slug/tea') return send(store);
      const detail = products.find((item) => '/api/v1/products/' + item.id === pathname);
      if (detail) return send(detail);
      if (pathname === '/api/v1/stores/' + store.id + '/products')
        return send({ products: slicePage(products, searchParams), totalCount: products.length });
      if (pathname === '/rest/v1/products' && searchParams.get('store_id') === 'eq.' + store.id) {
        const id = searchParams.get('id');
        return send(
          id ? products.filter((item) => 'eq.' + item.id === id) : slicePage(products, searchParams)
        );
      }
      send({}, 404);
    }
    const { origin, page } = await openAccount(t, client, handle, {
      store: client === 'vendor' ? store : undefined,
    });
    await page.goto(origin + (client === 'vendor' ? '/dashboard/products' : '/stores/tea'));
    await roundTrip(page, 'Tea ', 20, {
      open: page.getByRole('link', { name: client === 'vendor' ? 'Edit' : /Tea 21/ }),
      back:
        client === 'vendor'
          ? page.getByRole('button', { name: 'Cancel' })
          : page.locator('nav').getByRole('link', { name: store.name, exact: true }),
    });

    if (client === 'storefront') {
      for (const path of ['/stores/tea', '/stores/tea/products/' + products[20].id]) {
        const url = origin + path + '?offset=20';
        unavailable = true;
        await page.goto(url);
        const retry = page.getByRole('link', { name: 'Try again' });
        await retry.waitFor();
        unavailable = false;
        await retry.click();
        await page.getByText('Tea 21', { exact: true }).filter({ visible: true }).first().waitFor();
        assert.equal(page.url(), url);
      }
    }
  });
}
