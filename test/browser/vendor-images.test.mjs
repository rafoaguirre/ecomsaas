import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { openEditor } from './vendor-fixture.mjs';

const photo = await readFile(
  new URL('../../clients/storefront/public/catalog/tidal.webp', import.meta.url)
);
const selected = { name: 'private-file.webp', mimeType: 'image/webp', buffer: photo };

for (const create of [true, false]) {
  for (const clear of [false, true]) {
    test(
      (create ? 'create' : 'edit') +
        (clear ? ' after clearing a selection' : ' with an untouched picker') +
        ' saves without a photo upload',
      { timeout: 45000 },
      async (t) => {
        const saved = 'https://images.example.test/products/saved.webp';
        const images = create ? [] : [{ src: saved, main: true }];
        const { page, save, attempts, files } = await openEditor(t, {
          create,
          uploads: true,
          photo,
          images,
        });
        const picker = page.getByLabel(create ? 'Add an image' : 'Replace main image');
        await picker.waitFor();
        await page.getByLabel('Name *').fill('Mint tea');
        await page.getByLabel('Price *').fill('4.75');
        if (clear) {
          await picker.setInputFiles(selected);
          const preview = page.getByAltText('Selected image preview');
          await preview.waitFor();
          await page.getByRole('button', { name: 'Clear selection' }).click();
          await preview.waitFor({ state: 'hidden' });
        }

        // The fixture rejects the first API request. An empty picker must reach
        // the API as an ordinary JSON save on both the first attempt and retry.
        const alert = page.locator('form [role=alert]');
        await save.click();
        await alert.waitFor();
        assert.equal(attempts.length, 1);
        await save.click();
        await alert.waitFor({ state: 'hidden' });
        assert.equal(attempts.length, 2);
        assert.deepEqual(attempts[1], attempts[0]);
        assert.equal(attempts[1].name, 'Mint tea');
        assert.equal(files.length, 0);
        for (const field of ['images', 'imageVersion', 'removeImage']) {
          assert.equal(Object.hasOwn(attempts[1], field), false);
        }
        if (!create) {
          assert.equal(await page.getByAltText('Current product image').getAttribute('src'), saved);
        }
      }
    );
  }

  test(
    (create ? 'create' : 'edit') +
      ' previews an image, preserves it across retry and saves through the authenticated action',
    { timeout: 45000 },
    async (t) => {
      const { page, save, attempts, files } = await openEditor(t, { create, uploads: true, photo });
      await page.getByLabel('Name *').fill('Green tea');
      await page.getByLabel('Price *').fill('5.25');
      const chooser = page.getByLabel('Add an image');
      await chooser.setInputFiles({
        name: 'not-photo.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('text'),
      });
      await page.getByText(/Cannot use this file/).waitFor();
      await save.click();
      assert.equal(attempts.length, 0);
      await page.getByRole('button', { name: 'Clear selection' }).click();
      await chooser.setInputFiles(selected);
      const preview = page.getByAltText('Selected image preview');
      await preview.waitFor();
      await save.click();
      await page.locator('form [role=alert]').waitFor();
      assert.ok(await preview.isVisible());
      assert.equal(attempts.length, 1);
      await save.click();
      await page.locator('form [role=alert]').waitFor({ state: 'hidden' });
      assert.equal(attempts.length, 2);
      assert.deepEqual(attempts[1], attempts[0]);
      assert.equal(files.length, 2);
      for (const file of files) {
        assert.equal(file.name, 'image');
        assert.deepEqual(Buffer.from(await file.arrayBuffer()), photo);
      }
      assert.equal(
        attempts[0].imageVersion,
        create ? undefined : createHash('sha256').update('[]').digest('hex')
      );
      assert.equal(attempts[0].images, undefined);
      if (create) {
        await page.getByRole('link', { name: 'Edit', exact: true }).waitFor();
        await page.locator('img[src$="/products/photo.webp"]').first().waitFor();
      } else {
        await page.getByAltText('Current product image').waitFor();
        const remove = page.getByLabel('Remove main image');
        await remove.check();
        assert.equal(await page.getByLabel('Replace main image').isEnabled(), false);
        await save.click();
        await page.getByLabel('Add an image').waitFor();
        assert.equal(attempts[2].removeImage, true);
        assert.notEqual(attempts[2].imageVersion, attempts[1].imageVersion);
        assert.equal(files.length, 2);
      }
    }
  );
}

test('missing storage keeps the product editor usable without an upload control', async (t) => {
  const { page, save } = await openEditor(t);
  await page.getByText(/Image uploads are unavailable/).waitFor();
  assert.equal(await page.locator('[type=file]').count(), 0);
  assert.ok(await save.isEnabled());
});
