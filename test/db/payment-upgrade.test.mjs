import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migration = (name) =>
  readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

async function applyPending(db, name, sql = migration(name)) {
  const version = name.split('_')[0];
  const installed = await db.query(
    'select version from supabase_migrations.schema_migrations where version=$1',
    [version]
  );
  if (installed.rows.length) return false;
  await db.transaction(async (transaction) => {
    await transaction.exec(sql);
    await transaction.query(
      'insert into supabase_migrations.schema_migrations(version) values ($1)',
      [version]
    );
  });
  return true;
}

test('recorded earlier payment and JSON-notification migrations upgrade through new versions', async () => {
  const db = new PGlite();
  const ids = {
    vendor: '00000000-0000-4000-8000-000000000001',
    buyer: '00000000-0000-4000-8000-000000000002',
    profile: '00000000-0000-4000-8000-000000000003',
    store: '00000000-0000-4000-8000-000000000004',
    product: '00000000-0000-4000-8000-000000000005',
    failed: '00000000-0000-4000-8000-000000000006',
    processing: '00000000-0000-4000-8000-000000000007',
    direct: '00000000-0000-4000-8000-000000000008',
  };
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      create schema supabase_migrations;
      create table supabase_migrations.schema_migrations(version text primary key);
    `);
    for (const name of [
      '20260326130503_initial_schema.sql',
      '20260402135423_products_table.sql',
      '20260408141024_orders_tables.sql',
      '20260408200001_atomic_order_save.sql',
      '20260413000001_optimistic_concurrency.sql',
      '20260413000002_reserve_stock_batch.sql',
      '20260413000003_payments_table.sql',
      '20260413000004_stale_order_cleanup_rpc.sql',
      '20260608000005_payments_provider_event_uniqueness.sql',
      '20260608000006_notification_deliveries.sql',
    ])
      await applyPending(db, name);

    await applyPending(
      db,
      '20261204000001_payment_recovery.sql',
      fixture('20261204000001_payment_recovery.previous.sql')
    );
    await applyPending(
      db,
      '20261204000002_notification_claim_recovery.sql',
      fixture('20261204000002_notification_claim.previous.sql')
    );
    await db.exec(`
      grant usage on schema public to anon, authenticated, service_role;
      grant all on all tables in schema public to service_role;
      grant all on all sequences in schema public to service_role;
    `);
    await db.query('insert into auth.users(id) values ($1),($2)', [ids.vendor, ids.buyer]);
    await db.query(
      `insert into public.profiles(id,email,full_name,role) values
      ($1,'vendor@example.com','Vendor','Vendor'),($2,'buyer@example.com','Buyer','Customer')`,
      [ids.vendor, ids.buyer]
    );
    await db.query(
      'insert into public.vendor_profiles(id,user_id,business_name) values ($1,$2,$3)',
      [ids.profile, ids.vendor, 'Store owner']
    );
    await db.query(
      'insert into public.stores(id,vendor_profile_id,name,slug) values ($1,$2,$3,$4)',
      [ids.store, ids.profile, 'Upgrade store', 'upgrade-store']
    );
    await db.query(
      `insert into public.products(id,store_id,name,slug,price_amount,price_currency,inventory)
      values ($1,$2,'Widget','widget',1000,'USD','{"trackQuantity":true,"quantity":8}')`,
      [ids.product, ids.store]
    );
    for (const [name, payment, metadata] of [
      [
        'failed',
        { method: 'STRIPE', provider: 'stripe', providerPaymentId: 'pi_failed', status: 'FAILED' },
        {},
      ],
      [
        'processing',
        {
          method: 'STRIPE',
          provider: 'stripe',
          providerPaymentId: 'pi_processing',
          status: 'PROCESSING',
        },
        {},
      ],
      ['direct', { method: 'STRIPE', status: 'PENDING' }, { paymentSetup: 'not_started' }],
    ]) {
      await db.query(
        `insert into public.orders(id,store_id,user_id,reference_id,subtotal_amount,subtotal_currency,total_amount,total_currency,payment,metadata,fulfillment,notes)
        values ($1,$2,$3,$4,2000,'USD',2000,'USD',$5,$6,'{"trackingNumber":"preserved"}','[{"note":"preserved"}]')`,
        [ids[name], ids.store, ids.buyer, name, JSON.stringify(payment), JSON.stringify(metadata)]
      );
      await db.query(
        `insert into public.order_items(id,order_id,product_id,product_name,quantity,unit_price_amount,unit_price_currency,subtotal_amount,subtotal_currency,total_amount,total_currency)
        values ($1,$2,$3,'Widget',2,1000,'USD',2000,'USD',2000,'USD')`,
        [randomUUID(), ids[name], ids.product]
      );
    }
    await db.exec(
      `insert into public.notification_deliveries(channel,idempotency_key,status) values ('email','already-delivered','sent')`
    );

    // A migration ledger skips previously installed versions even when their
    // local file contents have since changed.
    assert.equal(await applyPending(db, '20261204000001_payment_recovery.sql'), false);
    assert.equal(await applyPending(db, '20261204000002_notification_claim_recovery.sql'), false);
    const newlyApplied = [];
    for (const name of [
      '20261204000003_notification_claim_compatibility.sql',
      '20261204000004_order_placement_atomic.sql',
    ]) {
      if (await applyPending(db, name)) newlyApplied.push(name.split('_')[0]);
    }
    const candidates = async () =>
      (
        await db.query('select public.find_orders_needing_payment_reconciliation(100) as candidate')
      ).rows.map(({ candidate }) => candidate.id);
    assert.ok(!(await candidates()).includes(ids.failed));
    await assert.rejects(
      db.query(
        "select public.cancel_stale_order_safely($1,'PLACED','PROCESSING','pi_processing')",
        [ids.processing]
      ),
      (error) => error.code === '40001'
    );
    await assert.rejects(
      db.query("select public.cancel_stale_order_safely($1,'PLACED','PENDING',null)", [ids.direct]),
      (error) => error.code === '40001'
    );

    const forward = '20261204000005_payment_recovery_upgrade.sql';
    assert.equal(await applyPending(db, forward), true);
    newlyApplied.push(forward.split('_')[0]);
    assert.deepEqual(newlyApplied, ['20261204000003', '20261204000004', '20261204000005']);
    assert.equal(await applyPending(db, forward), false);
    assert.ok((await candidates()).includes(ids.failed));

    assert.equal(await applyPending(db, '20261204000006_payment_cleanup_claims.sql'), true);
    // The old RPC stored a successful but short receipt as a settled order.
    await db.query(
      `update public.orders set payment=jsonb_set(payment,'{status}','"PAID"') where id=$1`,
      [ids.failed]
    );
    await db.query(
      `insert into public.payments(order_id,store_id,provider,provider_payment_id,provider_event_id,method,status,amount,currency)
      values ($1,$2,'stripe','pi_failed','reconciliation:pi_failed:PAID','STRIPE','PAID',1500,'USD')`,
      [ids.failed, ids.store]
    );
    assert.ok(!(await candidates()).includes(ids.failed));
    assert.equal(await applyPending(db, '20261212000001_payment_mismatch_review.sql'), true);
    assert.equal(await applyPending(db, '20261212000002_inventory_reservations.sql'), true);
    assert.equal(await applyPending(db, '20261212000004_backend_readiness.sql'), true);
    assert.equal(await applyPending(db, '20261213000001_commerce_integrity.sql'), true);
    await db.exec('set role service_role');
    assert.equal(
      (await db.query('select public.backend_ready_20261213() as ready')).rows[0].ready,
      true
    );
    assert.ok((await candidates()).includes(ids.failed));
    assert.equal(
      (
        await db.query("select payment->>'status' as status from public.orders where id=$1", [
          ids.failed,
        ])
      ).rows[0].status,
      'REVIEW_REQUIRED'
    );
    const paid = {
      id: randomUUID(),
      order_id: ids.failed,
      store_id: ids.store,
      provider: 'stripe',
      provider_payment_id: 'pi_failed',
      provider_event_id: 'upgrade-paid',
      method: 'STRIPE',
      status: 'PAID',
      amount: '2000',
      currency: 'USD',
      metadata: {},
    };
    await db.query(
      "select public.reconcile_payment_outcome($1,'PLACED','REVIEW_REQUIRED','pi_failed','CONFIRMED',$2)",
      [ids.failed, JSON.stringify(paid)]
    );
    // Legacy line quantities alone cannot certify that placement debited stock.
    const claimProcessing = async () =>
      (
        await db.query(
          "select public.claim_stale_payment_cancellation($1,'PROCESSING','pi_processing') as acquired",
          [ids.processing]
        )
      ).rows[0].acquired;
    assert.equal(await claimProcessing(), false);
    await assert.rejects(
      db.query(
        "select public.cancel_stale_order_safely($1,'PLACED','PROCESSING','pi_processing')",
        [ids.processing]
      ),
      /Unverified inventory reservation/
    );
    assert.equal(
      (await db.query('select inventory from public.products where id=$1', [ids.product])).rows[0]
        .inventory.quantity,
      8
    );
    // An operator verified the original debit outside the old order snapshot.
    await db.query('insert into public.order_inventory_reservations values ($1,$2,2)', [
      ids.processing,
      ids.product,
    ]);
    assert.equal(await claimProcessing(), true);
    await db.query(
      "select public.cancel_stale_order_safely($1,'PLACED','PROCESSING','pi_processing')",
      [ids.processing]
    );
    await assert.rejects(
      db.query("select public.cancel_stale_order_safely($1,'PLACED','PENDING',null)", [ids.direct]),
      (error) => error.code === '40001'
    );
    const notification = (
      await db.query(`select public.claim_notification_delivery('email','already-delivered') as legacy,
      public.claim_notification_delivery_v2('email','already-delivered')->>'status' as modern`)
    ).rows[0];
    assert.deepEqual(notification, { legacy: false, modern: 'already_sent' });
    assert.deepEqual(
      (
        await db.query('select public.find_stale_orders_for_cleanup(now()) as page')
      ).rows[0].page.map((order) => order.id),
      [ids.direct]
    );
    const preserved = (
      await db.query('select status,payment,fulfillment,notes from public.orders where id=$1', [
        ids.failed,
      ])
    ).rows[0];
    assert.equal(preserved.status, 'CONFIRMED');
    assert.equal(preserved.payment.status, 'PAID');
    assert.equal(preserved.fulfillment.trackingNumber, 'preserved');
    assert.deepEqual(preserved.notes, [{ note: 'preserved' }]);
    assert.equal(
      (await db.query('select inventory from public.products where id=$1', [ids.product])).rows[0]
        .inventory.quantity,
      10
    );
    assert.equal(
      (await db.query('select count(*) from public.payments where order_id=$1', [ids.failed]))
        .rows[0].count,
      2
    );
    await db.exec('reset role');
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`);
      for (const sql of [
        'select public.find_orders_needing_payment_reconciliation(100)',
        'select public.find_stale_orders_for_cleanup(now())',
        `select public.cancel_stale_order_safely('${ids.direct}','PLACED','PENDING',null)`,
      ])
        await assert.rejects(db.query(sql), (error) => error.code === '42501');
      await db.exec('reset role');
    }
  } finally {
    await db.close();
  }
});
