import assert from 'node:assert/strict';
import { install } from './fixtures/install.mjs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('a clean database applies every migration and supports signup and backend readiness', async () => {
  const db = new PGlite();
  try {
    await install(db);
    await db.exec('set role service_role');
    assert.equal(
      (await db.query('select public.backend_ready_20261226() as ready')).rows[0].ready,
      true
    );
    assert.equal(
      (await db.query('select public.backend_ready_20261224() as ready')).rows[0].ready,
      true
    );
    await db.exec('reset role');
    await db.exec(`
      insert into auth.users(email, raw_user_meta_data, raw_app_meta_data) values
        ('vendor@example.test', '{"role":"Vendor","business_name":"Test store"}', '{"provider":"email"}'),
        ('buyer@example.test', '{"role":"Admin"}', null);
    `);
    const { rows } = await db.query(`
      select u.raw_app_meta_data->>'role' as claim, u.raw_app_meta_data->>'provider' as provider, p.role, v.business_name
      from auth.users u
      join public.profiles p on p.id = u.id
      left join public.vendor_profiles v on v.user_id = p.id
      order by u.email
    `);
    assert.deepEqual(rows, [
      { claim: 'Customer', provider: null, role: 'Customer', business_name: null },
      { claim: 'Vendor', provider: 'email', role: 'Vendor', business_name: 'Test store' },
    ]);
  } finally {
    await db.close();
  }
});
