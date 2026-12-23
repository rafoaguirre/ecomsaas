import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';
import test from 'node:test';
import { openWeb } from './web-fixture.mjs';

async function reservation(t) {
  const user = {
    id: randomUUID(),
    email: 'buyer@example.test',
    app_metadata: { role: 'Customer' },
  };
  const id = randomUUID(),
    storeId = randomUUID(),
    productId = randomUUID();
  const items = [{ productId, quantity: 1 }];
  const payment = {
    method: 'STRIPE',
    provider: 'stripe',
    providerPaymentId: 'pi_fixture',
    status: 'PENDING',
  };
  const fulfillment = {
    type: 'SHIPPING',
    recipientName: 'Test Buyer',
    address: {
      street: '1 Sample Road',
      city: 'Example',
      province: 'NS',
      country: 'CA',
      postalCode: 'A1A 1A1',
    },
  };
  const fingerprint = () =>
    createHash('sha256')
      .update(JSON.stringify({ items, payment: { method: payment.method }, fulfillment }))
      .digest('hex');
  const posts = [];
  const otherStore = randomUUID();
  let reads = 0;
  const path = '/api/v1/stores/' + storeId + '/checkout/' + id + '/recover';
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const metadata = { paymentSetup: 'started', fingerprint: fingerprint() };
    const status = payment.status === 'PAID' ? 'CONFIRMED' : 'PLACED';
    const common = { id, status, payment, fulfillment, metadata };
    const send = (data, code = 200) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (pathname === '/auth/v1/user') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader(
        'Access-Control-Allow-Headers',
        req.headers['access-control-request-headers'] ?? '*'
      );
      if (req.method === 'OPTIONS') return res.writeHead(204).end();
      return send(user);
    }
    if (pathname === '/rest/v1/orders')
      return send([
        {
          ...common,
          user_id: user.id,
          store_id: storeId,
          reference_id: 'ORD-1',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          stores: { name: 'Tea Shop' },
          subtotal_amount: 500,
          subtotal_currency: 'CAD',
          total_amount: 500,
          total_currency: 'CAD',
          order_items: [
            {
              id: randomUUID(),
              product_id: productId,
              product_name: 'Tea',
              quantity: 1,
              unit_price_amount: 500,
              unit_price_currency: 'CAD',
              total_amount: 500,
              total_currency: 'CAD',
            },
          ],
        },
      ]);
    if (pathname === '/api/v1/orders/' + id) {
      reads++;
      return send({
        ...common,
        userId: user.id,
        referenceId: 'ORD-1',
        storeId,
        items: [{ ...items[0], productName: 'Tea' }],
        total: { amount: '500', currency: 'CAD' },
      });
    }
    if (req.method === 'POST') {
      const body = await json(req);
      posts.push({ pathname, body });
      if (pathname === '/api/v1/stores/' + storeId + '/checkout' && payment.status === 'PAID')
        return send({
          paid: true,
          orderId: id,
          paymentIntentId: payment.providerPaymentId,
          amount: '500',
          currency: 'CAD',
          providerData: {},
        });
      if (pathname === '/api/v1/stores/' + otherStore + '/checkout')
        return send({ message: 'Unavailable' }, 504);
      if (
        pathname !== path ||
        body.mode !== 'shipping' ||
        body.fingerprint !== metadata.fingerprint
      )
        return send({ kind: 'review' });
      fulfillment.address.street = body.address.street;
      return send({ kind: 'updated', fingerprint: fingerprint() });
    }
    return send({}, 404);
  });
  const { origin, page } = await openWeb(t, 'storefront', server);
  const session = {
    user,
    access_token: 'test-session',
    refresh_token: 'fixture',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  };
  await page
    .context()
    .addCookies([
      {
        name: 'ecom-storefront-session',
        value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'),
        url: origin,
      },
    ]);
  return {
    page,
    origin,
    id,
    posts,
    payment,
    fulfillment,
    user,
    storeId,
    productId,
    otherStore,
    reads: () => reads,
  };
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
test(
  'an order without browser storage needs explicit review and stale tabs cannot overwrite a correction',
  { timeout: 45000 },
  async (t) => {
    const { page, origin, id, posts, fulfillment } = await reservation(t);
    const stale = await page.context().newPage();
    stale.setDefaultTimeout(10000);
    for (const [tab, address] of [
      [page, '2 Sample Road'],
      [stale, '3 Sample Road'],
    ]) {
      await tab.goto(origin + '/orders/' + id);
      await button(tab, 'Resume checkout').click();
      await button(tab, 'Edit shipping address').click();
      if (tab === page) {
        await button(tab, 'Review shipping address').click();
        await tab.getByText(/Enter a different address/).waitFor();
        await tab.getByLabel('Street Address').fill('  ');
        await button(tab, 'Review shipping address').click();
        await tab.getByText('Enter street address.').waitFor();
      }
      await tab.getByLabel('Street Address').fill(address);
      await button(tab, 'Review shipping address').click();
      await tab.getByText('New address', { exact: true }).waitFor();
      assert.equal(posts.length, 0);
    }
    await button(page, 'Save shipping address').click();
    await page.getByText(/Shipping updated/).waitFor();
    assert.equal(fulfillment.address.street, '2 Sample Road');
    await button(stale, 'Save shipping address').click();
    await stale.getByText(/Reload to check the latest status/).waitFor();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].body.mode, 'shipping');
    assert.equal(posts[0].body.address.street, '2 Sample Road');
    assert.equal(
      JSON.stringify(await page.context().storageState()).includes('Sample Road'),
      false
    );
    await page.reload();
    await button(page, 'Resume checkout').click();
    await page.locator('address').filter({ hasText: '2 Sample Road' }).first().waitFor();
    await button(page, 'Edit shipping address').click();
    await page.getByLabel('Street Address').fill('4 Sample Road');
    await button(page, 'Review shipping address').click();
    await button(page, 'Keep current address').click();
    await button(page, 'Continue to payment').waitFor();
    assert.equal(posts.length, 1);
  }
);
test(
  'an interrupted redirect waits for settlement and replay is read-only',
  { timeout: 45000 },
  async (t) => {
    const { page, origin, id, posts, payment, reads } = await reservation(t);
    const url = origin + '/checkout/confirmation?order=' + id + '&payment_intent=pi_fixture';
    const first = page.waitForResponse(
      (response) => response.url().endsWith('/api/v1/orders/' + id),
      { timeout: 10000 }
    );
    await page.goto(url);
    await first;
    payment.status = 'PAID';
    await page.getByText('Order Confirmed!').waitFor();
    assert.ok(reads() >= 2);
    await page.reload();
    await page.getByText('Order Confirmed!').waitFor();
    assert.equal(posts.length, 0);
  }
);

test(
  'a lost second-store response preserves a verified payment and the remaining attempt across reload',
  { timeout: 45000 },
  async (t) => {
    const { page, origin, posts, payment, user, storeId, productId, otherStore } =
      await reservation(t);
    payment.status = 'PAID';
    const key = 'ecomsaas-cart:v2:user:' + user.id;
    const line = {
      productId,
      storeId,
      productName: 'Tea',
      productSlug: 'tea',
      storeName: 'Tea Shop',
      storeSlug: 'tea-shop',
      quantity: 1,
      price: { amount: '500', currency: 'CAD' },
      lineId: randomUUID(),
    };
    const remaining = {
      ...line,
      storeId: otherStore,
      productId: randomUUID(),
      productName: 'Coffee',
      storeName: 'Coffee Shop',
      lineId: randomUUID(),
    };
    const items = [line, remaining];
    await page.addInitScript(
      ({ key, items }) => {
        if (!localStorage.getItem(key))
          localStorage.setItem(key, JSON.stringify({ version: 0, state: { items, receipts: [] } }));
      },
      { key, items }
    );
    async function submit() {
      await page.goto(origin + '/checkout');
      await button(page, 'Continue to Shipping').click();
      for (const [label, value] of [
        ['Full Name', 'Test Buyer'],
        ['Street Address', '1 Sample Road'],
        ['City', 'Example'],
        ['Province / State', 'NS'],
        ['Postal / Zip Code', 'A1A 1A1'],
      ])
        await page.getByLabel(label, { exact: true }).fill(value);
      await button(page, 'Review shipping address').click();
      await button(page, 'Continue to Payment').click();
    }
    await submit();
    await page.getByText('Order Confirmed!').waitFor();
    await button(page, 'Review remaining items').waitFor();
    const saved = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).state, key);
    assert.deepEqual(
      saved.items.map((i) => i.productId),
      [remaining.productId]
    );
    // A verified receipt retires its temporary marker after removing only the paid line.
    assert.deepEqual(saved.receipts, []);
    await page.getByText(/ORD-1/).first().waitFor();
    await submit();
    await page.getByText(/We lost the order response/).waitFor();
    assert.deepEqual(
      posts.map((p) => p.pathname),
      [storeId, otherStore, otherStore].map((id) => '/api/v1/stores/' + id + '/checkout')
    );
    assert.ok(posts[1].body.attemptId);
    assert.equal(posts[2].body.attemptId, posts[1].body.attemptId);
  }
);
