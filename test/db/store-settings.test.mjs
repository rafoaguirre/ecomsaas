import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { install } from './fixtures/install.mjs';

test('store settings compare and write only edited fields under the same lock', async () => {
  const db = new PGlite();
  try {
    await install(db);
    await db.exec(`insert into auth.users(email,raw_user_meta_data)
      values ('shop@example.test','{"role":"Vendor"}')`);
    const {
      rows: [store],
    } = await db.query(`insert into public.stores
      (vendor_profile_id,name,slug,is_active,metadata)
      select id,'Tea','tea',true,'{"cover":"tea.webp","showFullAddress":true}'
      from public.vendor_profiles returning *`);
    const edit = async (expected, changes, vendor = store.vendor_profile_id) => {
      const { rows } = await db.query('select * from public.edit_store_settings($1,$2,$3,$4)', [
        store.id,
        vendor,
        JSON.stringify(expected),
        JSON.stringify(changes),
      ]);
      return rows[0];
    };

    for (const role of ['anon', 'authenticated']) {
      await db.exec('set role ' + role);
      await assert.rejects(edit({}, {}), { code: '42501' });
      await db.exec('reset role');
    }
    await db.exec('set role service_role');
    await assert.rejects(edit({}, {}, randomUUID()), { code: 'PT409' });
    await assert.rejects(edit({}, { is_active: true }), { code: '22023' });
    await assert.rejects(edit({ slug: 'tea' }, { slug: 'new' }), { code: '22023' });

    await edit(
      { is_active: true, metadata: { showFullAddress: true } },
      { is_active: false, metadata: { showFullAddress: false } }
    );
    const saved = await edit({ phone_number: null }, { phone_number: '5555555' });
    assert.equal(saved.is_active, false);
    assert.deepEqual(saved.metadata, { cover: 'tea.webp', showFullAddress: false });

    // A conflict in any field must reject the entire edit.
    await assert.rejects(
      edit({ name: 'Tea', phone_number: null }, { name: 'Stale', phone_number: '9999999' }),
      { code: 'PT409' }
    );
    await assert.rejects(
      edit(
        { address: store.address, metadata: { showFullAddress: true } },
        { metadata: { showFullAddress: true } }
      ),
      { code: 'PT409' }
    );
    const restored = await edit({ is_active: false }, { is_active: true });
    assert.equal(restored.is_active, true);
    assert.equal(restored.name, 'Tea');
    assert.equal(restored.phone_number, '5555555');
    assert.deepEqual(restored.metadata, saved.metadata);

    // Two tabs start with the same private address. Neither save order may
    // publish a different address from the one the vendor reviewed.
    const hidden = { metadata: { showFullAddress: false } };
    const publish = { metadata: { showFullAddress: true } };
    const first = { address: { street: 'First' } };
    const second = { address: { street: 'Second' } };
    const initial = { address: store.address, ...hidden };
    await assert.rejects(edit({ address: store.address }, first), { code: '22023' });
    await assert.rejects(edit(hidden, publish), { code: '22023' });
    await edit(initial, first);
    await assert.rejects(edit(initial, publish), { code: 'PT409' });
    const reviewed = { ...first, ...hidden };
    await edit(reviewed, publish);
    await assert.rejects(edit(reviewed, second), { code: 'PT409' });
    const visible = await edit({ phone_number: '5555555' }, { phone_number: '5557777' });
    assert.deepEqual(visible.address, first.address);
    assert.equal(visible.metadata.showFullAddress, true);
    const privateStore = await edit(publish, hidden);
    assert.equal(privateStore.metadata.showFullAddress, false);
    const combined = await edit(reviewed, { ...second, ...publish });
    assert.deepEqual(combined.address, second.address);
    assert.equal(combined.metadata.showFullAddress, true);
  } finally {
    await db.close();
  }
});
