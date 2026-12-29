import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { json } from 'node:stream/consumers';
import test from 'node:test';
import { openAccount } from './web-fixture.mjs';

async function openSettings(t, overrides = {}) {
  const store = {
    id: randomUUID(),
    name: 'Sample shop',
    slug: 'sample-shop',
    store_type: 'GENERAL',
    is_active: true,
    description: null,
    email: null,
    phone_number: null,
    showFullAddress: false,
    address: {
      street: '1 Main',
      city: 'Town',
      province: 'NS',
      postalCode: 'A1A1A1',
      country: 'CA',
    },
    ...overrides,
  };
  const updates = [];
  async function handle(req, { pathname }, send) {
    if (req.method !== 'PUT' || pathname !== '/api/v1/stores/' + store.id) return send({}, 404);
    const body = await json(req);
    updates.push(body);
    if (body.phoneNumber && body.expected?.phoneNumber !== store.phone_number) return send({}, 409);
    store.is_active = body.isActive ?? store.is_active;
    store.phone_number = body.phoneNumber ?? store.phone_number;
    store.address = body.address ?? store.address;
    send(store);
  }
  const { origin, page } = await openAccount(t, 'vendor', handle, { store });
  return { origin, page, store, updates };
}

async function save(tab) {
  await tab.getByRole('button', { name: 'Save changes' }).click();
  await tab.locator('form [role=status]').waitFor();
}

test('a phone edit in a stale tab cannot reactivate a store', async (t) => {
  const { origin, page, store, updates } = await openSettings(t);
  const stale = await page.context().newPage();
  const active = (tab) => tab.getByRole('checkbox', { name: 'Store is active' });
  for (const tab of [page, stale]) {
    await tab.goto(origin + '/dashboard/settings');
    assert.equal(await active(tab).isChecked(), true);
  }
  await active(page).uncheck();
  await save(page);
  assert.equal(store.is_active, false);
  assert.equal(await active(stale).isChecked(), true);

  const phone = stale.getByLabel('Phone number');
  const number = '9025550123';
  await phone.fill(number);
  await save(stale);
  assert.deepEqual(updates, [
    { isActive: false, expected: { isActive: true } },
    { phoneNumber: number, expected: { phoneNumber: null } },
  ]);
  assert.equal(await active(stale).isChecked(), false);
  await stale.reload();
  assert.equal(await active(stale).isChecked(), false);
  assert.equal(await phone.inputValue(), number);

  // The first tab now has a stale phone number. A conflict must keep its draft.
  const draft = page.getByLabel('Phone number');
  await draft.fill('9025550999');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page
    .locator('form [role=alert]')
    .filter({ hasText: /Reload/ })
    .waitFor();
  assert.equal(await draft.inputValue(), '9025550999');
  assert.equal(store.phone_number, number);
  assert.equal(updates.length, 3);
});

test('a vendor can save a phone first and complete a legacy address later', async (t) => {
  const address = {
    street: '1 Main',
    street2: null,
    province: 'NY',
    postalCode: 10001,
    country: 'US',
  };
  const { origin, page, updates } = await openSettings(t, {
    description: 'First line\nSecond line',
    address,
  });
  await page.goto(origin + '/dashboard/settings');
  assert.equal(await page.getByLabel('Postal code').inputValue(), '10001');
  await page.getByLabel('Phone number').fill('2125550123');
  await save(page);
  assert.deepEqual(updates, [{ phoneNumber: '2125550123', expected: { phoneNumber: null } }]);

  await page.getByLabel('City').fill('New York');
  await save(page);
  assert.deepEqual(updates[1], {
    address: {
      street: '1 Main',
      city: 'New York',
      province: 'NY',
      postalCode: '10001',
      country: 'US',
    },
    expected: { address, showFullAddress: false },
  });
});
