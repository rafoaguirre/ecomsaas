import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { install } from './fixtures/install.mjs';

test('current release requires the functions and grants used by both clients and the API', async () => {
  const db = new PGlite();
  try {
    await install(db);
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

    for (const [signature, role] of [
      ['buyer_store(public.orders)', 'authenticated'],
      ['vendor_paid_revenue(uuid,date,date)', 'authenticated'],
      ['store_is_active(uuid)', 'authenticated'],
      ['edit_store_settings(uuid,uuid,jsonb,jsonb)', 'service_role'],
    ]) {
      for (const change of [
        `alter function public.${signature} rename to missing`,
        `revoke execute on function public.${signature} from ${role}`,
      ]) {
        await db.exec(`begin; ${change}`);
        await check(false, change);
        await db.exec('rollback');
      }
    }
    await check(true, 'restored schema');
  } finally {
    await db.close();
  }
});
