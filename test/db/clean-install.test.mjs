import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('a clean database applies every migration and supports signup and backend readiness', async () => {
  const db = new PGlite();
  try {
    // Only the managed Supabase roles and auth surface are external.
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create table auth.users (
        id uuid primary key default gen_random_uuid(), email text not null,
        raw_user_meta_data jsonb, raw_app_meta_data jsonb
      );
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      grant usage on schema public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to service_role;
    `);
    const directory = new URL('../../supabase/migrations/', import.meta.url);
    const migrations = readdirSync(directory)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    for (const name of migrations) {
      const source = readFileSync(new URL(name, directory), 'utf8');
      await db.transaction((tx) => tx.exec(source));
    }
    await db.exec('set role service_role');
    assert.equal(
      (await db.query('select public.backend_ready_20261220() as ready')).rows[0].ready,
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
