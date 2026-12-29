import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { json } from 'node:stream/consumers';
import test from 'node:test';
import { openAccount } from './web-fixture.mjs';

test('a phone edit in a stale tab cannot reactivate a store', async (t) => {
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
  };
  const updates = [];
  async function handle(req, { pathname }, send) {
    if (req.method !== 'PUT' || pathname !== '/api/v1/stores/' + store.id) return send({}, 404);
    const body = await json(req);
    updates.push(body);
    if (body.phoneNumber && body.expected?.phoneNumber !== store.phone_number) return send({}, 409);
    store.is_active = body.isActive ?? store.is_active;
    store.phone_number = body.phoneNumber ?? store.phone_number;
    send(store);
  }
  const { origin, page } = await openAccount(t, 'vendor', handle, { store });
  const stale = await page.context().newPage();
  const active = (tab) => tab.getByRole('checkbox', { name: 'Store is active' });
  async function save(tab) {
    await tab.getByRole('button', { name: 'Save changes' }).click();
    await tab.locator('form [role=status]').waitFor();
  }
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
