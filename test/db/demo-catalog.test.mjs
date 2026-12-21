import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { install } from './fixtures/install.mjs';

const sql = readFileSync(new URL('../../scripts/ops/demo-catalog.sql', import.meta.url), 'utf8');
const owners = [randomUUID(), randomUUID(), randomUUID()];
function catalog(users = owners, mode = 'preview') {
  return sql
    .replace('array[null, null, null]', "array['" + users.join("','") + "']")
    .replace("'preview';", "'" + mode + "';");
}

test('portfolio import is atomic, additive and replay-safe', async () => {
  const db = new PGlite();
  const apply = catalog(owners, 'apply-test-catalog');
  const snapshot = async () =>
    (
      await db.query(`
    select (select jsonb_agg(s order by id) from public.stores s) shops,
      (select jsonb_agg(p order by id) from public.products p) products,
      (select jsonb_agg(v order by id) from public.vendor_profiles v) vendors,
      (select jsonb_agg(u order by id) from auth.users u) users,
      (select jsonb_agg(p order by id) from public.profiles p) profiles
  `)
    ).rows[0];
  try {
    await install(db);
    const existing = randomUUID();
    const buyer = randomUUID();
    for (const id of [...owners, existing, buyer]) {
      await db.query(
        `insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
        values ($1,$2,now(),$3::jsonb)`,
        [id, id + '@example.test', JSON.stringify({ role: id === buyer ? 'Customer' : 'Vendor' })]
      );
    }
    await db.query(
      `insert into public.stores(vendor_profile_id,name,slug)
      select id,'Original','original' from public.vendor_profiles where user_id=$1`,
      [existing]
    );
    await db.exec(`insert into public.products(store_id,name,slug,price_amount,price_currency)
      select id,'Original item','first-light',900,'CAD' from public.stores`);
    const before = await snapshot();
    await assert.rejects(db.exec(sql), /distinct test vendor/);
    await assert.rejects(db.exec(catalog(owners, 'typo')), /Invalid demo mode/);
    await assert.rejects(
      db.exec(catalog([owners[0], owners[0], owners[2]])),
      /distinct test vendor/
    );
    await assert.rejects(
      db.exec(catalog([owners[0], owners[1], buyer], 'apply-test-catalog')),
      /confirmed active/
    );
    await assert.rejects(
      db.exec(catalog([owners[0], owners[1], existing], 'apply-test-catalog')),
      /already in use/
    );
    await db.exec(catalog());
    assert.deepEqual(await snapshot(), before);
    // A slug collision in the final shop must roll back both earlier inserts.
    await db.exec("update public.stores set slug='harbour-and-field',is_active=false");
    const conflict = await snapshot();
    await assert.rejects(db.exec(apply), /already in use/);
    assert.deepEqual(await snapshot(), conflict);
    await db.exec("update public.stores set slug='original',is_active=true");
    const original = await snapshot();
    await db.exec(apply);
    const after = await snapshot();
    assert.equal(after.shops.length, 4);
    assert.equal(after.products.length, 19);
    for (const key of ['users', 'profiles', 'vendors']) assert.deepEqual(after[key], original[key]);
    for (const key of ['shops', 'products'])
      assert.deepEqual(
        after[key].find((row) => row.id === original[key][0].id),
        original[key][0]
      );
    const paths = new Set();
    for (const shop of after.shops.filter((s) => s.slug !== 'original')) {
      paths.add(shop.metadata.cover);
      const products = after.products.filter((p) => p.store_id === shop.id);
      assert.equal(products.length, 6);
      for (const product of products) {
        assert.equal(product.price_currency, 'CAD');
        assert.equal(product.inventory.trackQuantity, true);
        paths.add(product.images[0].src);
      }
    }
    assert.equal(paths.size, 21);
    await db.exec(
      `update public.products set inventory='{"trackQuantity":true,"quantity":2}',price_amount=3100 where slug='tidal'`
    );
    const edited = await snapshot();
    await db.exec(apply);
    assert.deepEqual(await snapshot(), edited);
    await db.exec("update public.products set metadata='{}' where slug='tidal'");
    await assert.rejects(db.exec(apply), /Incomplete or conflicting/);
    for (const path of paths) {
      assert.match(path, /^\/catalog\/[a-z-]+\.webp$/);
      assert.ok(
        statSync(new URL('../../clients/storefront/public' + path, import.meta.url)).size > 100
      );
    }
  } finally {
    await db.close();
  }
});
