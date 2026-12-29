import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { install } from './fixtures/install.mjs';

test('current release requires the functions and grants used by both clients and the API', async () => {
  const db = new PGlite();
  try {
    await install(db);
    await db.exec(readFileSync(new URL('./fixtures/commerce-grants.sql', import.meta.url), 'utf8'));
    async function check(current, reason) {
      await db.exec('set role service_role');
      const { rows } = await db.query(`
        select public.backend_ready_20261226() as previous,
               public.backend_ready_20261229() as current
      `);
      assert.deepEqual(rows, [{ previous: true, current }], reason);
      await db.exec('reset role');
    }

    await check(true, 'clean install and previous release');
    for (const role of ['anon', 'authenticated']) {
      const { rows } = await db.query(
        `select has_function_privilege('${role}', 'public.backend_ready_20261229()', 'execute') as allowed`
      );
      assert.equal(rows[0].allowed, false);
    }

    async function missing(change) {
      await db.exec(`begin; ${change}`);
      await check(false, change);
      await db.exec('rollback');
    }
    for (const [signature, role] of [
      ['buyer_store(public.orders)', 'authenticated'],
      ['vendor_paid_revenue(uuid,date,date)', 'authenticated'],
      ['store_is_active(uuid)', 'authenticated'],
      ['edit_store_settings(uuid,uuid,jsonb,jsonb)', 'service_role'],
    ]) {
      await missing(`alter function public.${signature} rename to missing`);
      await missing(`revoke execute on function public.${signature} from ${role}`);
    }
    await missing('revoke usage on schema public from public, authenticated');
    await missing('revoke execute on function auth.uid() from public, authenticated');
    for (const table of ['orders', 'order_items', 'vendor_profiles', 'stores', 'products']) {
      for (const role of ['authenticated', 'service_role']) {
        await missing(`revoke select on public.${table} from ${role}`);
      }
    }
    await missing('revoke update on public.stores from service_role');
    await check(true, 'restored schema');

    // Installations with narrower grants still support the settings RPC and dashboard.
    const {
      rows: [order],
    } = await db.query(`
      select string_agg(quote_ident(column_name), ',') as columns
      from information_schema.columns where table_schema='public' and table_name='orders'
    `);
    await db.exec(`
      revoke select on public.orders from authenticated;
      grant select (${order.columns}) on public.orders to authenticated;
      revoke select on public.vendor_profiles from authenticated;
      grant select (id, user_id, verification_status, onboarding_completed)
        on public.vendor_profiles to authenticated;
      revoke update on public.stores from service_role;
      grant update (name, description, email, phone_number, phone_country_code, address,
        store_type, is_active, operating_hours, metadata) on public.stores to service_role;
    `);
    await check(true, 'sufficient column grants');
    await missing('revoke select (id) on public.orders from authenticated');
    await missing('revoke update (metadata) on public.stores from service_role');
    await missing('revoke select (user_id) on public.vendor_profiles from authenticated');
  } finally {
    await db.close();
  }
});
