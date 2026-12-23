import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { install } from './fixtures/install.mjs';

test('catalog visibility, initial setup and concurrent edits', async (t) => {
  const db = new PGlite();
  const rows = async (q, args = []) => (await db.query(q, args)).rows;
  const first = async (q, args) => (await rows(q, args))[0];
  const owner = randomUUID(),
    other = randomUUID();
  const user = async (id) => first('select id from public.vendor_profiles where user_id=$1', [id]);
  const create = (id, draft) =>
    first('select s.* from public.complete_initial_store($1,$2) s', [id, JSON.stringify(draft)]);
  const patch = (expected, changes, storeId = store.id) =>
    first('select p.* from public.edit_catalog_product($1,$2,$3,$4) p', [
      product,
      storeId,
      JSON.stringify(expected),
      JSON.stringify(changes),
    ]);
  const product = randomUUID();
  let store;
  try {
    await install(db);
    for (const id of [owner, other]) {
      await rows(
        `insert into auth.users(id,email,raw_user_meta_data) values($1,$2,'{"role":"Vendor"}')`,
        [id, id + '@example.test']
      );
    }
    const draft = {
      id: randomUUID(),
      vendor_profile_id: (await user(owner)).id,
      slug: 'sample-shop',
      name: 'Sample shop',
      address: { city: 'Example' },
      store_type: 'GENERAL',
      metadata: {},
    };
    const otherDraft = { ...draft, id: randomUUID(), vendor_profile_id: (await user(other)).id };
    await db.exec(`
    grant usage on schema auth to anon,authenticated;
    grant select on public.vendor_profiles,public.products,public.stores to anon,authenticated;
    create or replace function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('test.viewer',true),'')::uuid $$;
 `);
    await t.test(
      'only the backend can use the projection, initial setup and edit functions',
      async () => {
        for (const role of ['anon', 'authenticated']) {
          await db.exec('set role ' + role);
          await assert.rejects(rows('select * from public.catalog_products_v1'), { code: '42501' });
          await assert.rejects(create(owner, draft), { code: '42501' });
          await assert.rejects(patch({}, {}, randomUUID()), { code: '42501' });
          await db.exec('reset role');
        }
        await db.exec('set role service_role');
        assert.deepEqual(
          await first(
            'select public.backend_ready_20261223() previous, public.backend_ready_20261224() current_release'
          ),
          { previous: true, current_release: true }
        );
      }
    );
    await t.test(
      'initial setup binds the profile, reuses an existing hidden store and rolls back on collision',
      async () => {
        await assert.rejects(create(other, draft), { code: 'P0002' });
        store = await create(owner, draft);
        assert.equal(store.is_active, false);
        assert.equal(store.vendor_profile_id, draft.vendor_profile_id);
        assert.deepEqual(await create(owner, { ...draft, id: randomUUID() }), store);
        assert.deepEqual(
          await create(owner, { ...draft, id: randomUUID(), slug: 'stale-tab', name: 'Other' }),
          store
        );
        await assert.rejects(create(other, otherDraft), { code: '23505' });
        assert.equal(
          (
            await first(
              'select onboarding_completed from public.vendor_profiles where user_id=$1',
              [other]
            )
          ).onboarding_completed,
          false
        );
        await rows(
          "update public.vendor_profiles set onboarding_completed=false,business_name='Kept' where id=$1",
          [draft.vendor_profile_id]
        );
        assert.deepEqual(await create(owner, draft), store);
        assert.deepEqual(
          await first(
            'select business_name,onboarding_completed from public.vendor_profiles where id=$1',
            [draft.vendor_profile_id]
          ),
          { business_name: 'Kept', onboarding_completed: true }
        );
        assert.equal((await rows('select id from public.stores')).length, 1);
        await rows('update public.vendor_profiles set onboarding_completed=true where user_id=$1', [
          other,
        ]);
        await assert.rejects(create(other, { ...otherDraft, slug: 'changed' }), { code: '40001' });
        await rows(
          'update public.vendor_profiles set onboarding_completed=false where user_id=$1',
          [other]
        );
        await create(other, { ...otherDraft, slug: 'other-shop' });
      }
    );
    await rows(
      `insert into public.products(id,store_id,name,slug,price_amount,price_currency,metadata,inventory)
    values ($1,$2,'Original','original',250,'CAD','{"source":"test"}','{"quantity":2,"trackQuantity":true}')`,
      [product, store.id]
    );
    await t.test(
      'store visibility applies before paging, retains owner access and does not change product flags',
      async () => {
        await rows(
          `insert into public.products(store_id,name,slug,price_amount,price_currency,is_active)
    values ($1,'Visible','visible',300,'CAD',true),($1,'Hidden','hidden',200,'CAD',false)`,
          [otherDraft.id]
        );
        await rows('update public.stores set is_active=true where id=$1', [otherDraft.id]);
        const page = () =>
          rows(
            'select name, count(*) over()::int as total from public.catalog_products_v1 order by price_amount limit 1'
          );
        assert.deepEqual(await page(), [{ name: 'Visible', total: 1 }]);
        const visible = () => rows('select name from public.products where id=$1', [product]);
        for (const [viewer, count] of [
          [other, 0],
          [owner, 1],
        ]) {
          await rows("select set_config('test.viewer',$1,false)", [viewer]);
          await db.exec('set role authenticated');
          assert.equal((await visible()).length, count);
          await db.exec('reset role');
        }
        await db.exec('set role service_role');
        await rows('update public.stores set is_active=true where id=$1', [store.id]);
        assert.deepEqual(await page(), [{ name: 'Original', total: 2 }]);
        await rows('update public.products set is_active=false where id=$1', [product]);
        assert.deepEqual(await page(), [{ name: 'Visible', total: 1 }]);
        await rows('update public.products set is_active=true where id=$1', [product]);
      }
    );
    await t.test(
      'disjoint edits survive and overlapping edits conflict on the full prior field value',
      async () => {
        await patch({ name: 'Original' }, { name: 'Updated' });
        const edited = await patch(
          { price_amount: '250', price_currency: 'CAD' },
          { price_amount: '400', price_currency: 'USD' }
        );
        assert.equal(edited.name, 'Updated');
        assert.equal(Number(edited.price_amount), 400);
        const missing = { compare_at_price_amount: null, compare_at_price_currency: null };
        const zero = { compare_at_price_amount: '0', compare_at_price_currency: 'CAD' };
        const replacement = { compare_at_price_amount: '350', compare_at_price_currency: 'USD' };
        await patch(missing, zero);
        await assert.rejects(patch(missing, replacement), { code: '40001' });
        const changed = await patch(zero, replacement);
        assert.equal(Number(changed.compare_at_price_amount), 350);
        assert.equal(changed.compare_at_price_currency, 'USD');
        await assert.rejects(patch(zero, missing), { code: '40001' });
        await assert.rejects(
          patch(
            { name: 'Original', description: null },
            { name: 'Conflict', description: 'stale' }
          ),
          { code: '40001' }
        );
        await assert.rejects(
          patch(
            { price_amount: '400', price_currency: 'CAD' },
            { price_amount: '900', price_currency: 'CAD' }
          ),
          { code: '40001' }
        );
        await assert.rejects(patch({ name: 'Updated' }, { name: 'Wrong shop' }, otherDraft.id), {
          code: '40001',
        });
        await assert.rejects(patch({ store_id: store.id }, { store_id: otherDraft.id }), {
          code: '22023',
        });
        await assert.rejects(patch({}, { tags: ['tag'] }), { code: '22023' });
        await patch(
          { metadata: { source: 'test' } },
          { metadata: { source: 'test', added: true } }
        );
        await assert.rejects(patch({ metadata: { source: 'test' } }, { metadata: {} }), {
          code: '40001',
        });
        assert.equal(
          (await patch({ description: null }, { description: 'New' })).description,
          'New'
        );
      }
    );
    await t.test(
      'stale image changes cannot overwrite a gallery or partially apply a product edit',
      async () => {
        const gallery = [{ src: 'https://images.example.test/products/one.webp', main: true }];
        await patch({ images: [] }, { images: gallery });
        await assert.rejects(patch({ images: [], name: 'Updated' }, { images: [], name: 'Lost' }), {
          code: '40001',
        });
        const intact = await patch({ description: 'New' }, { description: 'Edited' });
        assert.equal(intact.name, 'Updated');
        assert.deepEqual(intact.images, gallery);
        assert.deepEqual((await patch({ images: gallery }, { images: [] })).images, []);
      }
    );
    await t.test(
      'reservation and release cannot be overwritten by a stale inventory edit or unrelated save',
      async () => {
        const stock = (quantity) => ({ trackQuantity: true, quantity });
        const available = async () =>
          (
            await first('select availability from public.catalog_products_v1 where id=$1', [
              product,
            ])
          ).availability;
        await patch({ inventory: stock(2) }, { inventory: stock(0) });
        assert.equal(await available(), 'OUT_OF_STOCK');
        await assert.rejects(patch({ inventory: stock(2) }, { inventory: stock(8) }), {
          code: '40001',
        });
        assert.deepEqual(
          (await patch({ name: 'Updated' }, { name: 'New label' })).inventory,
          stock(0)
        );
        await patch({ inventory: stock(0) }, { inventory: stock(2) });
        assert.equal(await available(), 'AVAILABLE');
        await assert.rejects(patch({ inventory: stock(0) }, { inventory: stock(12) }), {
          code: '40001',
        });
        await patch({ inventory: stock(2) }, { inventory: { trackQuantity: false, quantity: 0 } });
        assert.equal(await available(), 'AVAILABLE');
        await patch({ availability: 'AVAILABLE' }, { availability: 'COMING_SOON' });
        assert.equal(await available(), 'COMING_SOON');
      }
    );
  } finally {
    await db.close();
  }
});
