import assert from 'node:assert/strict';
import test from 'node:test';
import { openEditor } from './vendor-fixture.mjs';

const tracked = { trackQuantity: true, quantity: 4, lowStockThreshold: 2 };

for (const [scenario, options] of [
  ['create', { create: true }],
  ['enable tracking', { inventory: null }],
  ['edit tracked stock', { inventory: tracked }],
]) {
  test(
    scenario + ' retains the product draft through a rejected save and retry',
    { timeout: 45000 },
    async (t) => {
      const { page, save, attempts } = await openEditor(t, options);
      const name = page.getByLabel('Name *');
      const price = page.getByLabel('Price *');
      const tracking = page.getByLabel('Stock tracking');
      const quantity = page.getByLabel('Available quantity');
      const threshold = page.getByLabel('Low stock threshold');
      await name.fill('Mint tea');
      await page.getByLabel('Description').fill('Loose leaf');
      await page.getByLabel('Currency').selectOption('USD');
      await price.fill('1000000');
      if (!options.inventory) await tracking.selectOption('on');
      await quantity.fill('0');
      await threshold.fill('0');
      await save.click();
      const priceError = page.locator('#price-error');
      await priceError.waitFor();
      assert.match(await priceError.innerText(), /999999\.99/);
      assert.equal(await price.getAttribute('aria-invalid'), 'true');
      assert.equal(await price.getAttribute('aria-describedby'), 'price-error');
      assert.equal(attempts.length, 0);
      await price.fill('1.234');
      await save.click();
      assert.match(await priceError.innerText(), /decimal places/);
      assert.equal(attempts.length, 0);

      // Let the maximum price reach the API. The fixture rejects this first
      // valid request to exercise preserving the draft after a server error.
      await price.fill('999999.99');
      await priceError.waitFor({ state: 'hidden' });
      assert.equal(await price.getAttribute('aria-invalid'), 'false');
      await save.click();
      await page.locator('form [role=alert]').waitFor();

      assert.equal(await tracking.inputValue(), 'on');
      assert.equal(await quantity.inputValue(), '0');
      assert.equal(await threshold.inputValue(), '0');
      assert.equal(await name.inputValue(), 'Mint tea');
      assert.equal(await price.inputValue(), '999999.99');
      assert.equal(attempts.length, 1);
      assert.deepEqual(attempts[0].price, { amount: '99999999', currency: 'USD' });

      // Correct only the rejected price. No other field should have to be entered again.
      await price.fill('3.75');
      await save.click();
      await page.locator('form [role=alert]').waitFor({ state: 'hidden' });
      assert.equal(attempts.length, 2);
      const [first, retry] = attempts;
      assert.deepEqual(retry, { ...first, price: { amount: '375', currency: 'USD' } });
      assert.equal(retry.description, 'Loose leaf');
      assert.deepEqual(retry.inventory, {
        ...(!options.inventory && { trackQuantity: true }),
        quantity: 0,
        lowStockThreshold: 0,
      });
      if (options.create) {
        await page.getByText('0 in stock', { exact: true }).waitFor();
      } else {
        assert.deepEqual(retry.expected.inventory, options.inventory);
        await page.reload();
        assert.equal(await tracking.inputValue(), 'on');
        assert.equal(await quantity.inputValue(), '0');
      }
    }
  );
}

test(
  'a stock conflict preserves the draft but blocks another save until reload',
  { timeout: 45000 },
  async (t) => {
    const { page, save, attempts } = await openEditor(t, { inventory: tracked, conflict: true });
    await page.getByLabel('Active', { exact: true }).uncheck();
    await page.getByLabel('Availability').selectOption('COMING_SOON');
    await page.getByLabel('Available quantity').fill('1');
    await save.click();
    const reload = page.getByRole('link', { name: 'Reload the current details' });
    await reload.waitFor();
    assert.equal(await save.isDisabled(), true);
    assert.equal(await page.getByLabel('Active', { exact: true }).isChecked(), false);
    assert.equal(await page.getByLabel('Availability').inputValue(), 'COMING_SOON');
    assert.equal(await page.getByLabel('Stock tracking').inputValue(), 'on');
    assert.equal(await page.getByLabel('Available quantity').inputValue(), '1');
    await reload.click();
    await page.getByRole('button', { name: 'Save changes', disabled: false }).waitFor();
    assert.equal(await page.getByLabel('Available quantity').inputValue(), '3');
    assert.equal(attempts.length, 1);
  }
);
