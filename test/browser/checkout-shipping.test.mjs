import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';
import test from 'node:test';
import { openWeb } from './web-fixture.mjs';

async function reservation(t, conflict = false) {
  const user = {
    id: randomUUID(),
    email: 'buyer@example.test',
    app_metadata: { role: 'Customer' },
  };
  const id = randomUUID(),
    storeId = randomUUID(),
    productId = randomUUID(),
    itemId = randomUUID();
  const createdAt = new Date().toISOString();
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
  let settleAfterDetail;
  const path = '/api/v1/stores/' + storeId + '/checkout/' + id + '/recover';
  const server = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const metadata = { paymentSetup: 'started', fingerprint: fingerprint() };
    const status =
      payment.status === 'PAID'
        ? 'CONFIRMED'
        : payment.status === 'CANCELLED'
          ? 'CANCELLED'
          : 'PLACED';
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
    if (pathname === '/rest/v1/orders') {
      const fields = searchParams.get('select')?.split(',') ?? [];
      const seller = {
        name: 'Tea Shop',
        address: { street: '12 Seller Lane', postalCode: 'B1A1A1' },
      };
      send([
        {
          ...common,
          user_id: user.id,
          store_id: storeId,
          reference_id: 'ORD-1',
          created_at: createdAt,
          updated_at: createdAt,
          buyer_store: fields.includes('buyer_store') ? seller : undefined,
          store_name: fields.includes('store_name:buyer_store->>name') ? seller.name : undefined,
          subtotal_amount: 500,
          subtotal_currency: 'CAD',
          total_amount: 500,
          total_currency: 'CAD',
          order_items: [
            {
              id: itemId,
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
      if (settleAfterDetail && searchParams.get('id') === 'eq.' + id)
        payment.status = settleAfterDetail;
      return;
    }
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
    const checkout = '/api/v1/stores/' + storeId + '/checkout';
    if (conflict && posts.length >= 2 && pathname === checkout + '/' + posts[1].body.attemptId)
      return send({ conflictOrderId: id });
    if (req.method === 'POST') {
      const body = await json(req);
      posts.push({ pathname, body });
      if (conflict && pathname === checkout) {
        if (posts.length === 2)
          return send(
            { message: 'Review existing checkout', details: { reason: 'CHECKOUT_CONFLICT' } },
            409
          );
        return send({ message: 'Unavailable' }, 504);
      }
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
  await page.context().addCookies([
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
    async settleDuringLoad(status) {
      settleAfterDetail = status;
      const started = Promise.withResolvers();
      const refresh = Promise.withResolvers();
      // Hold the browser's refresh after its independent order check, before
      // Next starts streaming a response. Leave the first navigation alone.
      await page.route(
        (url) => url.pathname === '/orders/' + id,
        async (route) => {
          if (reads > 0) {
            started.resolve();
            await refresh.promise;
          }
          await route.continue();
        }
      );
      return { started: started.promise, release: refresh.resolve };
    },
  };
}

test('buyer history shows the store name and the printable invoice includes its address', async (t) => {
  const { page, origin, payment } = await reservation(t);
  payment.status = 'PAID';
  await page.goto(origin + '/orders');
  const main = page.getByRole('main');
  const order = main.getByRole('link', { name: /ORD-1.*Tea Shop/ });
  await order.waitFor();
  assert.doesNotMatch(await main.innerText(), /Seller Lane/);
  await order.click();
  await main.getByRole('link', { name: 'View printable invoice' }).click();
  await main.getByText('12 Seller Lane, B1A1A1').waitFor();
});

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
      const detail = await tab.goto(origin + '/orders/' + id);
      assert.match(detail.headers()['cache-control'], /\bno-store\b/);
      assert.equal(detail.headers()['content-security-policy'], "img-src 'self'");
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

async function cartCheckout(
  { page, origin, user, storeId, productId, otherStore },
  multiStore = false
) {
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
  const items = multiStore ? [line, remaining] : [line];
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
  return { key, submit, remaining };
}

for (const [terminal, heading, label] of [
  ['PAID', 'This order was paid', 'Paid'],
  ['CANCELLED', 'This order was cancelled', 'Payment cancelled'],
]) {
  test(
    `a rejected retry opens only the original order and cannot replay after ${terminal}`,
    { timeout: 45000 },
    async (t) => {
      const fixture = await reservation(t, true);
      const { page, id, payment, posts, user, storeId, productId } = fixture;
      const { key, submit } = await cartCheckout(fixture);
      const attemptKey = 'ecom.checkout.' + user.id + '.' + storeId;
      const attempt = () =>
        page.evaluate((key) => JSON.parse(localStorage.getItem(key)), attemptKey);
      await submit();
      await page.getByText(/We lost the order response/).waitFor();
      const rejected = await attempt();
      await submit();
      const notice = page.getByRole('alert').filter({ hasText: 'To avoid a duplicate purchase' });
      const link = notice.getByRole('link', { name: 'Review existing order' });
      await link.click();
      await page.waitForURL('**/orders/' + id);
      await button(page, 'Resume checkout').click();
      await button(page, 'Edit shipping address').waitFor();
      assert.deepEqual(await attempt(), rejected);
      assert.deepEqual(
        posts.map((p) => p.body.attemptId),
        [rejected.attemptId, rejected.attemptId]
      );

      payment.status = terminal;
      await page.setViewportSize({ width: 375, height: 800 });
      await submit();
      await link.waitFor();
      assert.doesNotMatch(await notice.innerText(), /reserved|cancelled|paid/i);
      assert.equal(await link.evaluate((node) => node.getClientRects().length), 1);
      await link.click();
      await page.getByRole('heading', { name: heading, exact: true }).waitFor();
      assert.equal(await button(page, 'Resume checkout').count(), 0);
      assert.deepEqual(await attempt(), rejected);
      await button(page, 'Allow a new purchase').click();
      await page.getByText(/Earlier checkout link removed/).waitFor();
      assert.equal(posts.length, 2);
      assert.equal(await attempt(), null);
      const cart = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).state, key);
      assert.deepEqual(
        cart.items.map((item) => item.productId),
        [productId]
      );
      assert.deepEqual(cart.receipts, []);
      await submit();
      await page.getByText(/We lost the order response/).waitFor();
      assert.equal(posts.length, 3);
      assert.notEqual(posts[2].body.attemptId, rejected.attemptId);
    }
  );

  test(
    `a retry that becomes ${terminal} during page load waits for the updated order summary`,
    { timeout: 45000 },
    async (t) => {
      const fixture = await reservation(t, true);
      const { page, posts, user, storeId } = fixture;
      const { key, submit } = await cartCheckout(fixture);
      const attemptKey = 'ecom.checkout.' + user.id + '.' + storeId;
      const saved = (key) => page.evaluate((key) => localStorage.getItem(key), key);
      await page.setViewportSize({ width: 375, height: 800 });
      await submit();
      await page.getByText(/We lost the order response/).waitFor();
      const cart = await saved(key);
      const attempt = await saved(attemptKey);
      assert.ok(cart && attempt);
      const refresh = await fixture.settleDuringLoad(terminal);
      const summary = page.getByRole('main');
      try {
        await submit();
        await page.getByRole('link', { name: 'Review existing order' }).click();
        await page.getByText(/The order status changed/).waitFor();
        await refresh.started;
        await summary.getByText('Payment pending', { exact: true }).waitFor();
        assert.equal(fixture.reads(), 1);
        for (const action of ['Allow a new purchase', 'Resume checkout', 'Cancel reservation'])
          assert.equal(await button(page, action).count(), 0);
        assert.equal(await saved(attemptKey), attempt);
        assert.equal(await saved(key), cart);
        assert.equal(posts.length, 2);
      } finally {
        refresh.release();
      }
      await summary.getByRole('heading', { name: heading, exact: true }).waitFor();
      await summary.getByText(label, { exact: true }).waitFor();
      // The new summary must trigger a fresh ownership check before clearing the link.
      assert.ok(fixture.reads() >= 2);
      assert.equal(await summary.getByText(/The order status changed/).count(), 0);
      for (const action of ['Resume checkout', 'Cancel reservation'])
        assert.equal(await button(page, action).count(), 0);
      assert.equal(await saved(attemptKey), attempt);
      assert.equal(await saved(key), cart);
      assert.equal(await summary.getByText('Payment pending', { exact: true }).count(), 0);
      const pending = page.getByText('Payment pending', { exact: true });
      assert.equal(await pending.filter({ visible: true }).count(), 0);
      await button(page, 'Allow a new purchase').click();
      await page.getByText(/Earlier checkout link removed/).waitFor();
      assert.equal(await saved(attemptKey), null);
      assert.equal(await saved(key), cart);
      assert.equal(posts.length, 2);
    }
  );
}

test(
  'a lost second-store response preserves a verified payment and the remaining attempt across reload',
  { timeout: 45000 },
  async (t) => {
    const fixture = await reservation(t);
    const { page, posts, payment, storeId, otherStore } = fixture;
    const { key, submit, remaining } = await cartCheckout(fixture, true);
    payment.status = 'PAID';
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
