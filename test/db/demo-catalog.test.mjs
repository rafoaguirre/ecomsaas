import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { install } from './fixtures/install.mjs';
import { catalog, sql } from './fixtures/demo-catalog.mjs';

const owners = [randomUUID(), randomUUID(), randomUUID()];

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
    await db.exec(catalog(owners));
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
    // Exercise the actual service projection, including private rows with a matching product slug.
    const project = async () =>
      (await db.query('select public.portfolio_catalog_v1() as demo')).rows[0].demo;
    await db.exec('set role service_role');
    const demo = await project();
    assert.equal(demo.stores.length, 3);
    assert.equal(demo.products.length, 18);
    assert.equal(demo.products.find((p) => p.id === 'tidal').price.amount, '3100');
    assert.doesNotMatch(
      JSON.stringify(demo),
      /Original|Sample Lane|postalCode|inventory|metadata|vendor|[0-9a-f]{8}-[0-9a-f]{4}-/i
    );
    await db.exec(
      'reset role; grant select on public.stores,public.products,public.vendor_profiles to anon,authenticated; grant usage on schema auth to anon,authenticated'
    );
    for (const role of ['anon', 'authenticated']) {
      await db.exec('set role ' + role);
      await assert.rejects(project(), /permission denied/);
      const visible = (
        await db.query(
          'select (select count(*)::int from public.stores) shops, (select count(*)::int from public.products) products'
        )
      ).rows[0];
      assert.deepEqual(
        visible,
        role === 'anon' ? { shops: 0, products: 0 } : { shops: 4, products: 19 }
      );
      await db.exec('reset role');
    }
    const tidal = async () => (await project()).products.find((p) => p.id === 'tidal');
    await db.exec(
      `update public.products set inventory='{"trackQuantity":true,"quantity":0}' where slug='tidal'`
    );
    assert.equal((await tidal()).availability, 'OUT_OF_STOCK');
    assert.equal('inventory' in (await tidal()), false);
    await db.exec(
      `update public.products set inventory='{"trackQuantity":true,"quantity":2}' where slug='tidal'`
    );
    assert.equal((await tidal()).availability, 'AVAILABLE');
    await db.exec("update public.stores set is_active=false where slug='northline-living'");
    assert.equal((await project()).products.length, 12);
    await db.exec("update public.stores set is_active=true where slug='northline-living'");
    await db.exec(
      "update public.products set slug='unapproved' where slug='first-light' and metadata->>'catalog'='portfolio-v1'"
    );
    assert.equal((await project()).products.length, 17);
    await db.exec("update public.products set slug='first-light' where slug='unapproved'");
    const edited = await snapshot();
    await db.exec(apply);
    assert.deepEqual(await snapshot(), edited);
    await db.exec("update public.products set metadata='{}' where slug='tidal'");
    assert.equal((await project()).products.length, 17);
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
