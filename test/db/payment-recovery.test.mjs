import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// Execute the production PL/pgSQL and schema in an isolated PostgreSQL WASM
// instance. Only Supabase's external auth schema/roles are supplied by fixtures;
// signup triggers are outside these payment/notification migration tests.
const db = new PGlite();
const migration = (name) =>
  readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const ids = {
  vendor: '00000000-0000-4000-8000-000000000001',
  buyer: '00000000-0000-4000-8000-000000000002',
  profile: '00000000-0000-4000-8000-000000000003',
  store: '00000000-0000-4000-8000-000000000004',
  product: '00000000-0000-4000-8000-000000000005',
  order: '00000000-0000-4000-8000-000000000006',
  item: '00000000-0000-4000-8000-000000000007',
};

before(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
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
    '20261204000001_payment_recovery.sql',
    '20261204000002_notification_claim_recovery.sql',
    '20261204000003_notification_claim_compatibility.sql',
    '20261204000004_order_placement_atomic.sql',
    '20261204000005_payment_recovery_upgrade.sql',
    '20261204000006_payment_cleanup_claims.sql',
    '20261212000001_payment_mismatch_review.sql',
    '20261212000002_inventory_reservations.sql',
    '20261212000004_backend_readiness.sql',
  ]) {
    await db.exec(migration(name));
  }
  await db.exec(`
    grant usage on schema public to anon, authenticated, service_role;
    grant all on all tables in schema public to service_role;
    grant all on all sequences in schema public to service_role;
  `);
});

after(async () => db.close());

beforeEach(async () => {
  await db.exec(`reset role; truncate public.notification_deliveries, auth.users cascade;`);
  await db.query('insert into auth.users(id) values ($1), ($2)', [ids.vendor, ids.buyer]);
  await db.query(
    `insert into public.profiles(id,email,full_name,role) values
    ($1,'vendor@example.com','Vendor','Vendor'), ($2,'buyer@example.com','Buyer','Customer')`,
    [ids.vendor, ids.buyer]
  );
  await db.query(
    `insert into public.vendor_profiles(id,user_id,business_name) values ($1,$2,'Store owner')`,
    [ids.profile, ids.vendor]
  );
  await db.query(
    `insert into public.stores(id,vendor_profile_id,name,slug) values ($1,$2,'Test store','test-store')`,
    [ids.store, ids.profile]
  );
  await db.query(
    `insert into public.products(id,store_id,name,slug,price_amount,price_currency,inventory)
    values ($1,$2,'Widget','widget',1000,'USD','{"trackQuantity":true,"quantity":8}')`,
    [ids.product, ids.store]
  );
  await db.query(
    `insert into public.orders(id,store_id,user_id,reference_id,subtotal_amount,subtotal_currency,total_amount,total_currency,payment,fulfillment,notes)
    values ($1,$2,$3,'TEST-1',2000,'USD',2000,'USD',$4,'{"trackingNumber":"preserve-me"}','[{"note":"existing"}]')`,
    [
      ids.order,
      ids.store,
      ids.buyer,
      JSON.stringify({
        method: 'STRIPE',
        provider: 'stripe',
        status: 'PENDING',
        providerPaymentId: 'pi_test',
        metadata: { preserve: true },
      }),
    ]
  );
  await db.query(
    `insert into public.order_items(id,order_id,product_id,product_name,quantity,unit_price_amount,unit_price_currency,subtotal_amount,subtotal_currency,total_amount,total_currency)
    values ($1,$2,$3,'Widget',2,1000,'USD',2000,'USD',2000,'USD')`,
    [ids.item, ids.order, ids.product]
  );
  // This fixture simulates a trusted placement of two tracked units.
  await db.query('insert into public.order_inventory_reservations values ($1,$2,2)', [
    ids.order,
    ids.product,
  ]);
});

async function asRole(role, run) {
  assert.ok(['anon', 'authenticated', 'service_role'].includes(role));
  await db.exec(`set role ${role}`);
  try {
    return await run();
  } finally {
    await db.exec('reset role');
  }
}

function payment(overrides = {}) {
  return {
    id: randomUUID(),
    order_id: ids.order,
    store_id: ids.store,
    provider: 'stripe',
    provider_payment_id: 'pi_test',
    provider_event_id: 'reconciliation:pi_test:PAID',
    method: 'STRIPE',
    status: 'PAID',
    amount: '2000',
    currency: 'USD',
    metadata: {},
    ...overrides,
  };
}

async function reconcile(
  record = payment(),
  expectedPayment = 'PENDING',
  nextStatus = 'CONFIRMED',
  expectedStatus = 'PLACED'
) {
  return asRole('service_role', () =>
    db.query(`select public.reconcile_payment_outcome($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)`, [
      ids.order,
      expectedStatus,
      expectedPayment,
      'pi_test',
      nextStatus,
      JSON.stringify(record),
      JSON.stringify([{ note: 'reconciled' }]),
    ])
  );
}

async function state() {
  const {
    rows: [order],
  } = await db.query('select status,payment,fulfillment,notes from public.orders where id=$1', [
    ids.order,
  ]);
  const {
    rows: [{ count }],
  } = await db.query('select count(*)::int as count from public.payments');
  const {
    rows: [{ quantity }],
  } = await db.query(
    `select (inventory->>'quantity')::int as quantity from public.products where id=$1`,
    [ids.product]
  );
  return { order, count, quantity };
}

async function placementPayload() {
  const {
    rows: [{ draft }],
  } = await db.query(`select to_jsonb(o) as draft from public.orders o where id=$1`, [ids.order]);
  const { rows: items } = await db.query(`select * from public.order_items where order_id=$1`, [
    ids.order,
  ]);
  return {
    order: {
      ...draft,
      id: randomUUID(),
      reference_id: 'provisional',
      payment: { method: 'STRIPE', status: 'PENDING' },
      metadata: { paymentSetup: 'started' },
    },
    items: items.map((item) => ({ ...item, id: randomUUID() })),
  };
}

async function place(payload) {
  const {
    rows: [{ order }],
  } = await asRole('service_role', () =>
    db.query('select public.place_order_atomic_v2($1::jsonb,$2::jsonb) as "order"', [
      JSON.stringify(payload.order),
      JSON.stringify(payload.items),
    ])
  );
  return order;
}

test('only a compatible service role can pass the backend startup gate', async () => {
  const check = async () =>
    (await db.query('select public.backend_ready_20261212() as ready')).rows[0].ready;
  assert.equal(await asRole('service_role', check), true);
  for (const role of ['anon', 'authenticated']) {
    await assert.rejects(asRole(role, check), (error) => error.code === '42501');
  }
  await db.exec('begin');
  try {
    await db.exec(
      'revoke execute on function public.place_order_atomic_v2(jsonb,jsonb) from service_role'
    );
    assert.equal(await asRole('service_role', check), false);
    await db.exec(
      'grant execute on function public.place_order_atomic_v2(jsonb,jsonb) to service_role'
    );
    await db.exec('alter table public.orders disable trigger orders_guard_payment_review');
    assert.equal(await asRole('service_role', check), false);
  } finally {
    await db.exec('rollback');
  }
});

test('placement reserves stock, allocates one reference and returns the aggregate idempotently', async () => {
  const payload = await placementPayload();
  const first = await place(payload);
  const replay = await place(payload);
  assert.equal(first.id, payload.order.id);
  assert.equal(first.reference_id, 'ORD-000001');
  assert.equal(replay.reference_id, first.reference_id);
  assert.equal(first.order_items.length, 1);
  assert.equal(first.metadata.paymentSetup, 'started');
  assert.equal((await state()).quantity, 6);
  const {
    rows: [counter],
  } = await db.query('select counter::int from public.store_order_counters where store_id=$1', [
    ids.store,
  ]);
  assert.equal(counter.counter, 1);
});

test('a reference allocation failure rolls back the reservation and leaves no order', async () => {
  const payload = await placementPayload();
  await db.exec(`create function public.reject_test_reference() returns trigger language plpgsql as $$ begin raise exception 'injected reference failure'; end $$;
    create trigger reject_test_reference before insert on public.store_order_counters for each row execute function public.reject_test_reference();`);
  try {
    await assert.rejects(place(payload), /injected reference failure/);
    assert.equal((await state()).quantity, 8);
    assert.equal(
      (await db.query('select id from public.orders where id=$1', [payload.order.id])).rows.length,
      0
    );
  } finally {
    await db.exec(
      'drop trigger reject_test_reference on public.store_order_counters; drop function public.reject_test_reference();'
    );
  }
});

test('an aggregate save failure rolls back stock, reference counter and partial order', async () => {
  const payload = await placementPayload();
  await db.exec(`create function public.reject_test_order_item() returns trigger language plpgsql as $$ begin raise exception 'injected item failure'; end $$;
    create trigger reject_test_order_item before insert on public.order_items for each row execute function public.reject_test_order_item();`);
  try {
    await assert.rejects(place(payload), /injected item failure/);
    assert.equal((await state()).quantity, 8);
    assert.equal(
      (await db.query('select id from public.orders where id=$1', [payload.order.id])).rows.length,
      0
    );
    assert.equal(
      (
        await db.query('select counter from public.store_order_counters where store_id=$1', [
          ids.store,
        ])
      ).rows.length,
      0
    );
  } finally {
    await db.exec(
      'drop trigger reject_test_order_item on public.order_items; drop function public.reject_test_order_item();'
    );
  }
});

test('authenticated table updates cannot spoof the server-owned payment setup marker', async () => {
  await db.exec(`update public.orders set metadata='{"paymentSetup":"started"}'`);
  // Isolate the column guard from the separate RLS ownership policies. This
  // models a vendor who already has permission to update their own order.
  await db.exec(`begin; alter table public.orders disable row level security;
    grant select,update on public.orders to authenticated; set local role authenticated;`);
  try {
    await assert.rejects(
      db.query(`update public.orders set metadata='{"paymentSetup":"not_started"}' where id=$1`, [
        ids.order,
      ]),
      (error) => error.code === '42501'
    );
  } finally {
    await db.exec('rollback');
  }
  assert.equal(
    (await db.query('select metadata from public.orders where id=$1', [ids.order])).rows[0].metadata
      .paymentSetup,
    'started'
  );
});

test('authenticated table inserts cannot fabricate a never-started setup marker', async () => {
  const payload = await placementPayload();
  await db.exec(`begin; alter table public.orders disable row level security;
    grant insert on public.orders to authenticated; set local role authenticated;`);
  try {
    await assert.rejects(
      db.query(
        `insert into public.orders(id,store_id,user_id,reference_id,subtotal_amount,subtotal_currency,total_amount,total_currency,payment,metadata)
      values($1,$2,$3,'SPOOF',2000,'USD',2000,'USD','{"status":"PENDING","method":"STRIPE"}','{"paymentSetup":"not_started"}')`,
        [payload.order.id, ids.store, ids.buyer]
      ),
      (error) => error.code === '42501'
    );
  } finally {
    await db.exec('rollback');
  }
});

test('failed ledger insert leaves the order eligible for a later reconciliation retry', async () => {
  await db.exec(`create function public.reject_test_payment() returns trigger language plpgsql as $$ begin raise exception 'injected ledger failure'; end $$;
    create trigger reject_test_payment before insert on public.payments for each row execute function public.reject_test_payment();`);
  try {
    await assert.rejects(reconcile(), /injected ledger failure/);
    const result = await state();
    assert.equal(result.order.status, 'PLACED');
    assert.equal(result.order.payment.status, 'PENDING');
    assert.equal(result.count, 0);
  } finally {
    await db.exec(
      'drop trigger reject_test_payment on public.payments; drop function public.reject_test_payment();'
    );
  }
  await reconcile();
  assert.equal((await state()).count, 1);
});

test('failed order update rolls back the already inserted ledger event', async () => {
  await db.exec(`create function public.reject_test_order() returns trigger language plpgsql as $$ begin raise exception 'injected order failure'; end $$;
    create trigger reject_test_order before update on public.orders for each row execute function public.reject_test_order();`);
  try {
    await assert.rejects(reconcile(), /injected order failure/);
    assert.equal((await state()).count, 0);
    assert.equal((await state()).order.payment.status, 'PENDING');
  } finally {
    await db.exec(
      'drop trigger reject_test_order on public.orders; drop function public.reject_test_order();'
    );
  }
});

test('successful reconciliation preserves unrelated data and replay cannot duplicate the ledger', async () => {
  const record = payment();
  await reconcile(record);
  let result = await state();
  assert.equal(result.order.status, 'CONFIRMED');
  assert.equal(result.order.payment.status, 'PAID');
  assert.equal(result.order.payment.metadata.preserve, true);
  assert.equal(result.order.fulfillment.trackingNumber, 'preserve-me');
  assert.deepEqual(result.order.notes, [{ note: 'existing' }, { note: 'reconciled' }]);
  const { rows: items } = await db.query('select id,quantity from public.order_items');
  assert.deepEqual(items, [{ id: ids.item, quantity: 2 }]);
  await assert.rejects(
    reconcile({ ...record, id: randomUUID() }),
    (error) => error.code === '40001'
  );
  result = await state();
  assert.equal(result.count, 1);
  assert.equal(result.order.status, 'CONFIRMED');
});

test('payment CAS rejects a stale observation even when the order status has not changed', async () => {
  await db.exec(`update public.orders set payment=jsonb_set(payment,'{status}','"PROCESSING"')`);
  await assert.rejects(reconcile(), (error) => error.code === '40001');
  const result = await state();
  assert.equal(result.order.status, 'PLACED');
  assert.equal(result.order.payment.status, 'PROCESSING');
  assert.equal(result.count, 0);
});

async function candidates(limit = 100, after) {
  const { rows } = await asRole('service_role', () =>
    after
      ? db.query(
          'select public.find_orders_needing_payment_reconciliation($1,$2::timestamptz,$3::uuid) as candidate',
          [limit, new Date(after.created_at).toISOString(), after.id]
        )
      : db.query('select public.find_orders_needing_payment_reconciliation($1) as candidate', [
          limit,
        ])
  );
  return rows.map(({ candidate }) => candidate);
}

test('a historical paid order without its ledger remains eligible until repair completes', async () => {
  await db.exec(
    `update public.orders set status='DELIVERED', payment=jsonb_set(payment,'{status}','"PAID"')`
  );
  assert.equal((await candidates())[0].id, ids.order);
  await reconcile(payment(), 'PAID', 'DELIVERED', 'DELIVERED');
  assert.equal((await state()).count, 1);
  assert.equal((await state()).order.status, 'DELIVERED');
  assert.deepEqual(await candidates(), []);
});

test('historical failed Stripe summaries remain eligible when a retry later succeeds', async () => {
  await db.exec(`update public.orders set payment=jsonb_set(payment,'{status}','"FAILED"')`);
  assert.equal((await candidates())[0].id, ids.order);
  await reconcile(payment(), 'FAILED');
  assert.equal((await state()).order.status, 'CONFIRMED');
  assert.equal((await state()).order.payment.status, 'PAID');
  assert.deepEqual(await candidates(), []);
});

test('installing recovery RPCs over legacy failed and paid summaries repairs both without data rewrites', async () => {
  // Roll back the temporary downgrade, including all function bodies and grants.
  await db.exec('begin');
  try {
    // These RPCs do not exist on the pre-recovery branch. Preserve the business
    // tables and populate states that its Stripe adapter and webhook could leave.
    await db.exec(`
    drop function public.reconcile_payment_outcome(uuid,text,text,text,text,jsonb,jsonb);
    drop function public.find_orders_needing_payment_reconciliation(integer,timestamptz,uuid);
    drop function public.cancel_stale_order_safely(uuid,text,text,text);
    update public.orders set payment=jsonb_set(payment,'{status}','"FAILED"');
  `);
    const legacyPaid = randomUUID();
    await db.query(
      `insert into public.orders(id,store_id,user_id,reference_id,status,subtotal_amount,subtotal_currency,total_amount,total_currency,payment)
    values ($1,$2,$3,'LEGACY-PAID','DELIVERED',2000,'USD',2000,'USD',$4)`,
      [
        legacyPaid,
        ids.store,
        ids.buyer,
        JSON.stringify({
          method: 'STRIPE',
          provider: 'stripe',
          providerPaymentId: 'pi_paid_legacy',
          status: 'PAID',
        }),
      ]
    );
    await db.exec(migration('20261204000001_payment_recovery.sql'));
    const eligible = await candidates();
    assert.deepEqual(new Set(eligible.map((order) => order.id)), new Set([ids.order, legacyPaid]));
    await reconcile(payment(), 'FAILED');
    await asRole('service_role', () =>
      db.query(
        `select public.reconcile_payment_outcome($1,'DELIVERED','PAID','pi_paid_legacy','DELIVERED',$2::jsonb)`,
        [
          legacyPaid,
          JSON.stringify(
            payment({
              order_id: legacyPaid,
              provider_payment_id: 'pi_paid_legacy',
              provider_event_id: 'reconciliation:pi_paid_legacy:PAID',
            })
          ),
        ]
      )
    );
    assert.deepEqual(await candidates(), []);
    const {
      rows: [repaired],
    } = await db.query('select status from public.orders where id=$1', [legacyPaid]);
    assert.equal(repaired.status, 'DELIVERED');
    assert.equal((await state()).quantity, 8);
  } finally {
    await db.exec('rollback');
  }
});

test('healthy paid orders cannot starve a newer pending order behind the SQL batch limit', async () => {
  await reconcile();
  await db.exec(`update public.orders set created_at=now()-interval '1 day'`);
  const pendingId = randomUUID();
  await db.query(
    `insert into public.orders(id,store_id,user_id,reference_id,subtotal_amount,subtotal_currency,total_amount,total_currency,payment)
    values ($1,$2,$3,'TEST-2',2000,'USD',2000,'USD',$4)`,
    [
      pendingId,
      ids.store,
      ids.buyer,
      JSON.stringify({
        method: 'STRIPE',
        provider: 'stripe',
        status: 'PENDING',
        providerPaymentId: 'pi_second',
      }),
    ]
  );
  await db.query(
    `insert into public.order_items(id,order_id,product_id,product_name,quantity,unit_price_amount,unit_price_currency,subtotal_amount,subtotal_currency,total_amount,total_currency)
    values ($1,$2,$3,'Widget',2,1000,'USD',2000,'USD',2000,'USD')`,
    [randomUUID(), pendingId, ids.product]
  );
  const batch = await candidates(1);
  assert.equal(batch.length, 1);
  assert.equal(batch[0].id, pendingId);
  assert.equal(batch[0].order_items.length, 1);
});

test('cursor pagination crosses a full processing batch using millisecond timestamps and stable IDs', async () => {
  // PostgreSQL stores microseconds, while the adapter round-trips through a
  // JavaScript Date. Every row falls in the same millisecond, with deliberately
  // different microseconds so raw timestamp ordering/comparison would repeat or
  // skip rows after the Date truncation.
  await db.exec(`update public.orders set
    payment=jsonb_set(payment,'{status}','"PROCESSING"'),
    created_at='2026-12-04T12:00:00.123999Z'`);
  await db.query(
    `insert into public.orders (
    id,store_id,user_id,reference_id,subtotal_amount,subtotal_currency,
    total_amount,total_currency,payment,created_at
  ) select
    ('00000000-0000-4000-8000-' || lpad((1000+n)::text,12,'0'))::uuid,
    $1,$2,'PAGE-' || n,2000,'USD',2000,'USD',
    jsonb_build_object('method','STRIPE','provider','stripe','status','PROCESSING','providerPaymentId','pi_page_' || n),
    '2026-12-04T12:00:00.123001Z'::timestamptz
  from generate_series(0,98) as n`,
    [ids.store, ids.buyer]
  );
  const pendingId = '00000000-0000-4000-8000-000000999999';
  await db.query(
    `insert into public.orders (
    id,store_id,user_id,reference_id,subtotal_amount,subtotal_currency,
    total_amount,total_currency,payment,created_at
  ) values ($1,$2,$3,'PAGE-PENDING',2000,'USD',2000,'USD',
    '{"method":"STRIPE","provider":"stripe","status":"PENDING","providerPaymentId":"pi_after_processing"}',
    '2026-12-04T12:00:00.123001Z')`,
    [pendingId, ids.store, ids.buyer]
  );
  await db.query(
    `insert into public.order_items (
    id,order_id,product_id,product_name,quantity,unit_price_amount,
    unit_price_currency,subtotal_amount,subtotal_currency,total_amount,total_currency
  ) select gen_random_uuid(),id,$1,'Widget',2,1000,'USD',2000,'USD',2000,'USD'
    from public.orders where id <> $2`,
    [ids.product, ids.order]
  );

  const first = await candidates(100);
  assert.equal(first.length, 100);
  assert.ok(first.every((order) => order.payment.status === 'PROCESSING'));
  const second = await candidates(100, first.at(-1));
  assert.deepEqual(
    second.map((order) => order.id),
    [pendingId]
  );
  assert.equal(new Set([...first, ...second].map((order) => order.id)).size, 101);
  assert.deepEqual(await candidates(100, second.at(-1)), []);
});

async function cancel(expectedPayment = 'PENDING', intent = 'pi_test') {
  return asRole('service_role', () =>
    db.query('select public.cancel_stale_order_safely($1,$2,$3,$4)', [
      ids.order,
      'PLACED',
      expectedPayment,
      intent,
    ])
  );
}

test('stale cursor crosses retained rows and cancelled pages at JavaScript timestamp precision', async () => {
  await db.exec('delete from public.orders');
  await db.query(
    `insert into public.orders (
    id,store_id,user_id,reference_id,subtotal_amount,subtotal_currency,total_amount,total_currency,payment,created_at
  ) select ('00000000-0000-4000-8000-' || lpad((1000+n)::text,12,'0'))::uuid,
    $1,$2,'STALE-PAGE-' || n,2000,'USD',2000,'USD',
    jsonb_build_object('method',case when n < 100 then 'CASH' else 'STRIPE' end,'status','PENDING'),
    case when n % 2 = 0 then '2026-12-01T00:00:00.123999Z'::timestamptz
      else '2026-12-01T00:00:00.123001Z'::timestamptz end
    from generate_series(0,1099) as n`,
    [ids.store, ids.buyer]
  );
  const lastId = '00000000-0000-4000-8000-000000999999';
  await db.query(
    `insert into public.orders (
    id,store_id,user_id,reference_id,subtotal_amount,subtotal_currency,total_amount,total_currency,payment,created_at
  ) values ($1,$2,$3,'STALE-PAGE-LAST',2000,'USD',2000,'USD',
    '{"method":"CASH","status":"PENDING"}','2026-12-01T00:00:00.123001Z')`,
    [lastId, ids.store, ids.buyer]
  );
  await db.query(
    `insert into public.order_items (
    id,order_id,product_id,product_name,quantity,unit_price_amount,unit_price_currency,subtotal_amount,subtotal_currency,total_amount,total_currency
  ) select gen_random_uuid(),id,$1,'Widget',1,2000,'USD',2000,'USD',2000,'USD' from public.orders`,
    [ids.product]
  );
  await db.exec(
    "insert into public.orders_without_payment_setup select id from public.orders where payment->>'method'='CASH'"
  );
  await db.exec(
    'insert into public.order_inventory_reservations select order_id,product_id,quantity from public.order_items'
  );
  let after;
  const visited = [];
  let cancelled = 0;
  while (true) {
    const { rows } = await asRole('service_role', () =>
      db.query('select public.find_stale_orders_for_cleanup($1,100,$2,$3) as page', [
        '2026-12-02T00:00:00Z',
        after?.createdAt ?? null,
        after?.id ?? null,
      ])
    );
    const page = rows[0].page;
    assert.ok(page.length <= 100);
    for (const order of page) {
      visited.push(order.id);
      if (order.payment.method === 'CASH') {
        await asRole('service_role', () =>
          db.query("select public.cancel_stale_order_safely($1,'PLACED','PENDING',null)", [
            order.id,
          ])
        );
        cancelled++;
      }
    }
    if (page.length < 100) break;
    const last = page.at(-1);
    after = { createdAt: new Date(last.created_at).toISOString(), id: last.id };
  }
  assert.equal(visited.length, 1101);
  assert.equal(new Set(visited).size, 1101);
  assert.equal(visited.at(-1), lastId);
  assert.equal(cancelled, 101);
  const { rows } = await db.query('select inventory from public.products where id=$1', [
    ids.product,
  ]);
  assert.equal(rows[0].inventory.quantity, 109);
});

test('stale cancellation releases actual stored quantities once, atomically', async () => {
  await cancel();
  assert.equal((await state()).quantity, 10);
  assert.equal((await state()).order.status, 'CANCELLED');
  await assert.rejects(cancel(), (error) => error.code === '40001');
  assert.equal((await state()).quantity, 10);
});

test('an inventory release failure rolls back the order cancellation', async () => {
  await db.exec(`create function public.reject_test_release() returns trigger language plpgsql as $$ begin raise exception 'injected release failure'; end $$;
    create trigger reject_test_release before update on public.products for each row execute function public.reject_test_release();`);
  try {
    await assert.rejects(cancel(), /injected release failure/);
    const result = await state();
    assert.equal(result.order.status, 'PLACED');
    assert.equal(result.order.payment.status, 'PENDING');
    assert.equal(result.quantity, 8);
  } finally {
    await db.exec(
      'drop trigger reject_test_release on public.products; drop function public.reject_test_release();'
    );
  }
});

test('paid orders and unresolved Stripe setup cannot release inventory', async () => {
  for (const status of ['PAID']) {
    await db.query(`update public.orders set payment=jsonb_set(payment,'{status}',$1::jsonb)`, [
      JSON.stringify(status),
    ]);
    await assert.rejects(cancel(status), (error) => error.code === '40001');
    assert.equal((await state()).quantity, 8);
    assert.equal((await state()).order.status, 'PLACED');
  }
  await db.exec(
    `update public.orders set payment=payment - 'providerPaymentId' || '{"status":"PENDING"}'`
  );
  await assert.rejects(cancel('PENDING', null), (error) => error.code === '40001');
  assert.equal((await state()).quantity, 8);
});

test('a formerly processing provider intent can release stock once cancellation is confirmed', async () => {
  await db.exec(`update public.orders set payment=jsonb_set(payment,'{status}','"PROCESSING"')`);
  await cancel('PROCESSING');
  assert.equal((await state()).order.status, 'CANCELLED');
  assert.equal((await state()).quantity, 10);
  await assert.rejects(cancel('PROCESSING'), (error) => error.code === '40001');
  assert.equal((await state()).quantity, 10);
});

test('only explicitly never-started electronic setup can expire without an intent', async () => {
  await db.exec(
    `update public.orders set payment=payment-'providerPaymentId', metadata='{"paymentSetup":"started"}'`
  );
  await assert.rejects(cancel('PENDING', null), (error) => error.code === '40001');
  assert.equal((await state()).quantity, 8);
  await db.exec(`update public.orders set metadata='{"paymentSetup":"not_started"}'`);
  await assert.rejects(cancel('PENDING', null), (error) => error.code === '40001');
  const payload = await placementPayload();
  payload.order.metadata.paymentSetup = 'not_started';
  const placed = await place(payload);
  await db.query("select public.cancel_stale_order_safely($1,'PLACED','PENDING',null)", [
    placed.id,
  ]);
  assert.equal((await state()).order.status, 'PLACED');
  assert.equal((await state()).quantity, 8);
});

test('a legacy worker cannot release electronic inventory during a rolling upgrade', async () => {
  const legacyCancel = () =>
    asRole('service_role', () =>
      db.query('select public.cancel_order_and_release_inventory($1::jsonb,$2::jsonb,$3)', [
        JSON.stringify({ id: ids.order, status: 'CANCELLED' }),
        JSON.stringify([{ product_id: ids.product, quantity: 999 }]),
        'PLACED',
      ])
    );
  await assert.rejects(legacyCancel(), (error) => error.code === '40001');
  assert.equal((await state()).quantity, 8);
  await db.exec(`update public.orders set payment='{"method":"CASH","status":"PENDING"}'`);
  await assert.rejects(legacyCancel(), (error) => error.code === '40001');
  await db.query('insert into public.orders_without_payment_setup values ($1)', [ids.order]);
  await legacyCancel();
  assert.equal((await state()).quantity, 10);
  await assert.rejects(legacyCancel(), (error) => error.code === '40001');
  assert.equal((await state()).quantity, 10);
});

test('anon and authenticated callers cannot claim notifications or invoke recovery RPCs', async () => {
  for (const role of ['anon', 'authenticated']) {
    await asRole(role, async () => {
      for (const sql of [
        `select public.claim_notification_delivery('email.low-stock-alert','key')`,
        `select public.claim_notification_delivery_v2('email.low-stock-alert','key')`,
        `select public.cancel_stale_order_safely('${ids.order}','PLACED','PENDING','pi_test')`,
        `select public.cancel_order_and_release_inventory('{}','[]','PLACED')`,
        `select public.cancel_stale_order_safely_v2('${ids.order}','PLACED','PENDING','pi_test')`,
        `select public.has_verified_inventory_reservation('${ids.order}')`,
        `select * from public.order_inventory_reservations`,
        `insert into public.order_inventory_reservations values ('${ids.order}','${ids.product}',0)`,
        `select public.reconcile_payment_outcome('${ids.order}','PLACED','PENDING','pi_test','CONFIRMED','{}')`,
        `select public.find_orders_needing_payment_reconciliation(100)`,
        `select public.find_orders_needing_payment_reconciliation(100,null::timestamptz,null::uuid)`,
        `select public.find_stale_orders_for_cleanup(now())`,
        `select public.place_order_atomic('{}','[]')`,
        `select public.place_order_atomic_v2('{}','[]')`,
        `select public.claim_stale_payment_cancellation('${ids.order}','PENDING','pi_test')`,
        `insert into public.orders_without_payment_setup values ('${ids.order}')`,
      ])
        await assert.rejects(db.query(sql), (error) => error.code === '42501');
    });
  }
  assert.equal(
    (await db.query('select count(*)::int as count from public.notification_deliveries')).rows[0]
      .count,
    0
  );
});

async function claim() {
  const {
    rows: [{ result }],
  } = await asRole('service_role', () =>
    db.query(
      `select public.claim_notification_delivery_v2('email.low-stock-alert','key',300,'{}') as result`
    )
  );
  return result;
}

test('notification claims distinguish active leases and completed deliveries, fencing expired owners', async () => {
  const first = await claim();
  assert.equal(first.status, 'claimed');
  assert.match(first.leaseToken, /^[0-9a-f-]{36}$/);
  const busy = await claim();
  assert.equal(busy.status, 'busy');
  assert.ok(busy.retryAfterSeconds > 0 && busy.retryAfterSeconds <= 300);
  await db.exec(
    `update public.notification_deliveries set claimed_at=now()-interval '301 seconds'`
  );
  const second = await claim();
  assert.equal(second.status, 'claimed');
  assert.notEqual(second.leaseToken, first.leaseToken);
  const finish = (token) =>
    asRole('service_role', () =>
      db.query(
        `update public.notification_deliveries set status='sent',delivered_at=now()
    where channel='email.low-stock-alert' and idempotency_key='key' and claim_token=$1 and status='pending' returning id`,
        [token]
      )
    );
  assert.equal((await finish(first.leaseToken)).rows.length, 0);
  assert.equal((await finish(second.leaseToken)).rows.length, 1);
  assert.deepEqual(await claim(), { status: 'already_sent' });
});

test('an explicitly failed notification is immediately reclaimable with a new lease token', async () => {
  const first = await claim();
  await asRole('service_role', () =>
    db.query(
      `update public.notification_deliveries set status='failed',last_error='provider unavailable'
    where channel='email.low-stock-alert' and idempotency_key='key' and claim_token=$1 and status='pending'`,
      [first.leaseToken]
    )
  );
  const retried = await claim();
  assert.equal(retried.status, 'claimed');
  assert.notEqual(retried.leaseToken, first.leaseToken);
});

test('a committed vendor confirmation wins before a cancellation claim', async () => {
  await db.exec("update public.orders set status='CONFIRMED'");
  const { rows } = await db.query(
    "select public.claim_stale_payment_cancellation($1,'PENDING','pi_test') as acquired",
    [ids.order]
  );
  assert.equal(rows[0].acquired, false);
});

test('a cancellation claim fences vendor transitions across retries and permits paid reconciliation', async () => {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { rows } = await db.query(
      "select public.claim_stale_payment_cancellation($1,'PENDING','pi_test') as acquired",
      [ids.order]
    );
    assert.equal(rows[0].acquired, true);
    await assert.rejects(
      db.exec("update public.orders set status='CONFIRMED'"),
      (e) => e.code === '40001'
    );
  }
  await reconcile();
  assert.equal((await state()).order.payment.status, 'PAID');
  assert.equal((await db.query('select * from public.stale_payment_cancellations')).rows.length, 0);
});

test('cash-labeled checkout timeout and replay of legacy metadata cannot authorize stock release', async () => {
  const payload = await placementPayload();
  payload.order.id = ids.order;
  payload.order.metadata.paymentSetup = 'not_started';
  await place(payload);
  for (const marker of ['started', 'not_started']) {
    await db.query(
      `update public.orders set payment='{"method":"CASH","status":"PENDING"}',metadata=jsonb_build_object('paymentSetup',$1::text)`,
      [marker]
    );
    await assert.rejects(cancel('PENDING', null), (e) => e.code === '40001');
    assert.equal((await state()).quantity, 8);
  }
});

test('an underpayment must not settle the full order during reconciliation', async () => {
  // A succeeded intent for USD 15.00 against a USD 20.00 order. The mismatch
  // path records the observation without changing the order lifecycle status.
  await reconcile(payment({ amount: '1500' }), 'PENDING', 'PLACED');
  const { order } = await state();
  assert.equal(order.status, 'PLACED');
  assert.notEqual(order.payment.status, 'PAID');
});

test('expiry must not restore units that placement never reserved', async () => {
  await db.exec(`update public.products set inventory='{"trackQuantity":false,"quantity":8}'`);
  const payload = await placementPayload();
  payload.order.metadata.paymentSetup = 'not_started';
  payload.order.payment.method = 'CASH';
  const placed = await place(payload);
  assert.equal(placed.order_items[0].quantity, 2);
  assert.equal((await state()).quantity, 8);

  // The vendor starts tracking inventory before the next cleanup run.
  await db.exec(`update public.products set inventory='{"trackQuantity":true,"quantity":8}'`);
  await asRole('service_role', () =>
    db.query("select public.cancel_stale_order_safely($1,'PLACED','PENDING',null)", [placed.id])
  );
  assert.equal((await state()).quantity, 8);
});

test('mixed carts restore only debited units across tracking changes and duplicate lines', async () => {
  const alternateProduct = randomUUID();
  await db.query(
    `insert into public.products(id,store_id,name,slug,price_amount,price_currency,inventory)
    values ($1,$2,'Other','other',1000,'USD','{"trackQuantity":false,"quantity":17}')`,
    [alternateProduct, ids.store]
  );
  const payload = await placementPayload();
  payload.order.metadata.paymentSetup = 'not_started';
  payload.items.push(
    { ...payload.items[0], id: randomUUID(), quantity: 1 },
    { ...payload.items[0], id: randomUUID(), product_id: alternateProduct, quantity: 4 }
  );
  const placed = await place(payload);
  assert.equal((await state()).quantity, 5);
  await db.exec(
    "update public.products set inventory=jsonb_set(inventory,'{trackQuantity}',to_jsonb(not (inventory->>'trackQuantity')::boolean))"
  );
  await place(payload);
  const expire = () =>
    asRole('service_role', () =>
      db.query(
        "select public.cancel_stale_order_safely_v2($1,'PLACED','PENDING',null) as released",
        [placed.id]
      )
    );
  assert.equal((await expire()).rows[0].released, 3);
  await assert.rejects(expire(), (e) => e.code === '40001');
  assert.equal((await state()).quantity, 8);
  assert.deepEqual(
    (await db.query('select inventory from public.products where id=$1', [alternateProduct]))
      .rows[0].inventory,
    { trackQuantity: true, quantity: 17 }
  );
});

test('replaying a historical order cannot fabricate a reservation for cleanup', async () => {
  await db.exec('delete from public.order_inventory_reservations');
  const payload = await placementPayload();
  payload.order.id = ids.order;
  await place(payload);
  assert.equal(
    (
      await db.query(
        "select public.claim_stale_payment_cancellation($1,'PENDING','pi_test') as acquired",
        [ids.order]
      )
    ).rows[0].acquired,
    false
  );
  await assert.rejects(cancel(), /Unverified inventory reservation/);
  assert.equal((await state()).order.status, 'PLACED');
  assert.equal((await state()).quantity, 8);
});

test('review retains the observed receipt and inventory, rejects stale writes and resolves only on an exact match', async () => {
  const short = payment({
    amount: '1500',
    status: 'REVIEW_REQUIRED',
    provider_event_id: 'evt_short',
  });
  await reconcile(short, 'PENDING', 'PLACED');
  assert.equal((await state()).order.payment.status, 'REVIEW_REQUIRED');
  assert.equal((await candidates())[0].id, ids.order);
  const receipt = (await db.query('select status,amount,currency from public.payments')).rows[0];
  assert.deepEqual(receipt, { status: 'REVIEW_REQUIRED', amount: 1500, currency: 'USD' });
  await reconcile({ ...short, id: randomUUID() }, 'REVIEW_REQUIRED', 'PLACED');
  assert.equal((await state()).order.notes.length, 2);
  assert.equal((await state()).count, 1);
  await assert.rejects(cancel('REVIEW_REQUIRED'), (e) => e.code === '40001');
  assert.equal((await state()).quantity, 8);
  await assert.rejects(
    db.exec("update public.orders set status='CONFIRMED'"),
    /Payment review required/
  );
  await assert.rejects(
    db.exec(`update public.orders set payment=jsonb_set(payment,'{status}','"PAID"')`),
    /Payment review required/
  );
  await assert.rejects(
    reconcile(payment({ status: 'PENDING' }), 'REVIEW_REQUIRED', 'PLACED'),
    (e) => e.code === '40001'
  );
  await assert.rejects(reconcile(payment({ amount: '1500' }), 'REVIEW_REQUIRED'), /does not match/);
  await assert.rejects(
    reconcile(payment({ provider_event_id: 'evt_short' }), 'REVIEW_REQUIRED'),
    /conflicts with existing receipt/
  );
  await assert.rejects(
    db.exec(`update public.orders set fulfillment='{"trackingNumber":"shipped"}'`),
    /Payment review required/
  );
  await reconcile(payment({ provider_event_id: 'evt_full' }), 'REVIEW_REQUIRED');
  await reconcile({ ...short, id: randomUUID() }, 'PAID', 'CONFIRMED', 'CONFIRMED');
  assert.equal((await state()).order.status, 'CONFIRMED');
  assert.equal((await state()).order.payment.status, 'PAID');
  assert.equal((await state()).count, 2);
  assert.deepEqual(await candidates(), []);
});

test('a currency mismatch also freezes an already-confirmed order until settled', async () => {
  await db.exec("update public.orders set status='CONFIRMED'");
  await reconcile(payment({ currency: 'CAD' }), 'PENDING', 'CONFIRMED', 'CONFIRMED');
  assert.equal((await state()).order.payment.status, 'REVIEW_REQUIRED');
  await assert.rejects(
    db.exec("update public.orders set status='PROCESSING'"),
    /Payment review required/
  );
  await reconcile(payment(), 'REVIEW_REQUIRED', 'CONFIRMED', 'CONFIRMED');
  await db.exec("update public.orders set status='PROCESSING'");
  assert.equal((await state()).order.payment.status, 'PAID');
});

test('only a verified webhook may recover an unattached checkout receipt', async () => {
  await db.exec(
    `update public.orders set payment=payment-'provider'-'providerPaymentId', metadata='{"paymentSetup":"started"}'`
  );
  const attach = (receipt) =>
    asRole('service_role', () =>
      db.query(
        "select public.reconcile_payment_outcome($1,'PLACED','PENDING',null,'PLACED',$2::jsonb)",
        [ids.order, JSON.stringify(receipt)]
      )
    );
  const short = payment({
    amount: '1500',
    status: 'REVIEW_REQUIRED',
    provider_event_id: 'evt_timeout',
  });
  await assert.rejects(attach(short), /Unknown payment intent/);
  await attach({ ...short, metadata: { source: 'payment-webhook' } });
  assert.equal((await state()).order.payment.providerPaymentId, 'pi_test');
  assert.equal((await state()).order.payment.status, 'REVIEW_REQUIRED');
  await reconcile(payment(), 'REVIEW_REQUIRED');
  assert.equal((await state()).order.payment.status, 'PAID');
});

describe('commerce and checkout recovery', () => {
  before(async () => {
    await db.exec(`alter table auth.users add column email text default 'customer@example.com';`);
    await db.exec(migration('20261213000001_commerce_integrity.sql'));
    await db.exec(migration('20261220000001_checkout_recovery.sql'));
    await db.exec(migration('20261222000001_portfolio_catalog.sql'));
    await db.exec(migration('20261223000001_buyer_cancellation.sql'));
    await db.exec(migration('20261224000001_catalog_integrity.sql'));
    await db.exec(migration('20261225000001_checkout_shipping.sql'));
    await db.exec(migration('20261226000001_email_retry_limits.sql'));
  });

  const original = {
    recipientName: 'Test Buyer',
    address: {
      street: '1 Sample Road',
      city: 'Example',
      province: 'NS',
      country: 'CA',
      postalCode: 'A1A 1A1',
    },
  };
  const replacement = { ...original, address: { ...original.address, street: '2 Sample Road' } };
  const revised = 'b'.repeat(64);
  const relay = () =>
    asRole('service_role', async () => (await db.query('select * from public.claim_order_emails()')).rows);
  const lease = (key, channel = 'email.order-status-update') =>
    asRole('service_role', async () => (await db.query(
      'select public.claim_notification_delivery_v2($1,$2) as result', [channel, key]
    )).rows[0].result);

  test('lost dispatches stop, preserve order, and never wake a manual hold', async () => {
    await db.exec(`insert into public.order_email_outbox(order_id,previous_status,new_status)
      select order_id,'PLACED','PROCESSING' from public.order_email_outbox`);
    const [first] = await relay();
    for (let attempt = 2; attempt <= 3; attempt++) {
      await db.exec('update public.order_email_outbox set next_delivery=now()');
      assert.deepEqual(await relay(), [first]);
    }
    await db.exec('update public.order_email_outbox set next_delivery=now()');
    assert.deepEqual(await relay(), []);
    assert.deepEqual((await db.query('select dispatch_attempts from public.order_email_outbox order by event_id')).rows,
      [{dispatch_attempts:3}, {dispatch_attempts:0}]);
    await db.exec("update public.order_email_outbox set dispatch_attempts=0,next_delivery='infinity'");
    assert.deepEqual(await relay(), []);
  });

  test('permanent failures fence queued duplicates and old clients without holding unrelated channels', async () => {
    const [{idempotencyKey: key}] = await relay();
    const owner = await lease(key);
    await db.query("update public.notification_deliveries set status='failed',email_suspended=true where claim_token=$1",
      [owner.leaseToken]);
    await db.exec('update public.order_email_outbox set next_delivery=now()');
    assert.deepEqual(await relay(), []);
    assert.deepEqual(await lease(key), { status: 'held' });
    assert.equal((await db.query("select public.claim_notification_delivery('email.order-status-update',$1) as ok",[key])).rows[0].ok, false);
    for (let i=0; i<5; i++) {
      const other = await lease(key,'low-stock');
      assert.equal(other.status,'claimed');
      await db.query("update public.notification_deliveries set status='failed' where claim_token=$1",[other.leaseToken]);
    }
    for (const role of ['anon','authenticated']) {
      for (const rpc of ['backend_ready_20261226()', 'claim_order_emails()', "claim_notification_delivery_v2('x','y')"]) {
        await assert.rejects(asRole(role, () => db.query('select public.'+rpc)), /permission denied/);
      }
    }
  });

  test('three leases survive retries, stale owners, crashed workers and sent cleanup', async () => {
    const [{idempotencyKey: key}] = await relay();
    const first = await lease(key);
    assert.equal((await lease(key)).status, 'busy');
    await db.exec("update public.notification_deliveries set status='failed'");
    const second = await lease(key);
    assert.notEqual(first.leaseToken, second.leaseToken);
    await db.exec("update public.notification_deliveries set claimed_at=now()-interval '6 minutes'");
    const third = await lease(key);
    assert.equal(third.status,'claimed');
    assert.equal((await lease(key)).status,'busy');
    await db.exec("update public.notification_deliveries set claimed_at=now()-interval '6 minutes'");
    assert.deepEqual(await lease(key), {status:'held'});
    await db.exec("update public.order_email_outbox set next_delivery=now()");
    assert.deepEqual(await relay(), []);
    assert.equal((await db.query("update public.notification_deliveries set status='sent' where claim_token=$1",[second.leaseToken])).affectedRows,0);
    await db.query("update public.notification_deliveries set status='sent' where claim_token=$1",[third.leaseToken]);
    assert.deepEqual(await lease(key), {status:'already_sent'});
    assert.deepEqual(await relay(), []);
    assert.deepEqual((await db.query('select * from public.order_email_outbox')).rows, []);
  });

  async function shippingCheckout() {
    const payload = await placementPayload();
    payload.order.fulfillment = { type: 'SHIPPING', ...original };
    payload.order.metadata.fingerprint = 'a'.repeat(64);
    const { id } = await place(payload);
    await asRole('service_role', () =>
      db.query("select public.attach_checkout_intent($1,$2,'stripe','example')", [id, ids.buyer])
    );
    const correct = async (overrides = {}, role = 'service_role') => {
      const args = {
        id,
        user: ids.buyer,
        store: ids.store,
        intent: 'example',
        fingerprint: 'a'.repeat(64),
        amount: 2000,
        currency: 'USD',
        old: original,
        next: replacement,
        revised,
        ...overrides,
      };
      return asRole(
        role,
        async () =>
          (
            await db.query(
              'select public.correct_checkout_shipping($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as result',
              [
                args.id,
                args.user,
                args.store,
                args.intent,
                args.fingerprint,
                args.amount,
                args.currency,
                JSON.stringify(args.old),
                JSON.stringify(args.next),
                args.revised,
              ]
            )
          ).rows[0].result
      );
    };
    return { id, correct, payload };
  }

  // The previous release delegated shipping reservations directly to place_order_atomic.
  test('legacy reservations at different destinations cannot converge during a correction', async () => {
    const { id, correct } = await shippingCheckout();
    const older = await placementPayload();
    older.order.fulfillment = { type: 'SHIPPING', ...replacement };
    older.order.metadata.fingerprint = revised;
    await asRole('service_role', () =>
      db.query('select public.place_order_atomic($1::jsonb,$2::jsonb)', [
        JSON.stringify(older.order),
        JSON.stringify(older.items),
      ])
    );
    const reservations = async () =>
      (
        await db.query('select * from public.orders where id in ($1,$2) order by id', [
          id,
          older.order.id,
        ])
      ).rows;
    const before = await reservations();
    assert.equal(before.length, 2);
    assert.equal(await correct(), 'review');
    assert.deepEqual(await reservations(), before);
    assert.equal((await state()).quantity, 4);
    assert.equal(await checkoutCheck(id, revised)(), 'review');
    assert.equal(await cancelBuyer(id, 'claim'), 'ready');
  });

  async function submitCheckout({ order, items }, role = 'service_role') {
    const result = await asRole(role, () =>
      db.query('select public.place_order_atomic_v3($1::jsonb,$2::jsonb) as result', [
        JSON.stringify(order),
        JSON.stringify(items),
      ])
    );
    return result.rows[0].result;
  }

  for (const outcome of ['paid', 'cancelled']) {
    test(
      'a rejected attempt cannot reserve again after the other order is ' + outcome,
      async () => {
        const { id } = await shippingCheckout();
        const retry = await placementPayload();
        retry.order.fulfillment = { type: 'SHIPPING', ...replacement };
        retry.order.metadata.fingerprint = revised;
        const conflict = { conflict: true };
        assert.deepEqual(await submitCheckout(retry), conflict);
        assert.deepEqual(await submitCheckout(retry), conflict);
        const refusal = await asRole('service_role', () =>
          db.query('select * from public.checkout_conflicts where attempt_order_id=$1', [
            retry.order.id,
          ])
        );
        assert.deepEqual(refusal.rows, [
          {
            attempt_order_id: retry.order.id,
            buyer_id: ids.buyer,
            store_id: ids.store,
            existing_order_id: id,
          },
        ]);
        if (outcome === 'paid') {
          const record = payment({
            order_id: id,
            provider_payment_id: 'example',
            provider_event_id: 'evt_resolved',
          });
          await asRole('service_role', () =>
            db.query(
              "select public.reconcile_payment_outcome($1,'PLACED','PENDING','example','CONFIRMED',$2::jsonb)",
              [id, JSON.stringify(record)]
            )
          );
        } else {
          assert.equal(await cancelBuyer(id, 'claim'), 'ready');
          assert.equal(await cancelBuyer(id, 'finish'), 'cancelled');
        }
        const snapshot = await state();
        assert.equal(snapshot.quantity, outcome === 'paid' ? 6 : 8);
        assert.deepEqual(await submitCheckout(retry), conflict);
        await assert.rejects(place(retry), /Existing checkout requires review/);
        retry.order.fulfillment = { type: 'SHIPPING', ...original };
        retry.order.metadata.fingerprint = 'a'.repeat(64);
        assert.deepEqual(await submitCheckout(retry), conflict);
        assert.deepEqual(await state(), snapshot);
        retry.order.id = randomUUID();
        assert.equal((await submitCheckout(retry)).id, retry.order.id);
        assert.equal((await state()).quantity, snapshot.quantity - 2);
      }
    );
  }

  test('a catalog refusal records only a competing basket and never the winning order itself', async () => {
    const { id, payload } = await shippingCheckout();
    const other = randomUUID();
    const record = async (attempt, buyer = ids.buyer, shop = ids.store, items = payload.items) =>
      (
        await asRole('service_role', () =>
          db.query('select public.record_shipping_conflict($1,$2,$3,$4) as result', [
            attempt,
            buyer,
            shop,
            JSON.stringify(items),
          ])
        )
      ).rows[0].result;
    assert.equal(await record(id), false);
    assert.equal(await record(other, ids.vendor), false);
    assert.equal(await record(other, ids.buyer, randomUUID()), false);
    assert.equal(
      await record(other, ids.buyer, ids.store, [{ ...payload.items[0], quantity: 1 }]),
      false
    );
    assert.equal(await record(other), true);
    assert.equal(await cancelBuyer(id, 'claim'), 'ready');
    assert.equal(await cancelBuyer(id, 'finish'), 'cancelled');
    assert.equal(await record(other), true);
    assert.deepEqual(await submitCheckout({ ...payload, order: { ...payload.order, id: other } }), {
      conflict: true,
    });
    assert.equal((await state()).quantity, 8);
  });

  test('only the backend can record or look up a checkout conflict', async () => {
    const payload = await placementPayload();
    for (const role of ['anon', 'authenticated']) {
      await assert.rejects(submitCheckout(payload, role), /permission denied/);
      await assert.rejects(
        asRole(role, () => db.query('select public.record_shipping_conflict(null,null,null,null)')),
        /permission denied/
      );
      await assert.rejects(
        asRole(role, () => db.query('select * from public.checkout_conflicts')),
        /permission denied/
      );
      await assert.rejects(
        asRole(role, () => db.query('select public.open_shipping_checkout(null,null,null,null)')),
        /permission denied/
      );
    }
    await assert.rejects(
      asRole('service_role', () => db.query('delete from public.checkout_conflicts')),
      /permission denied/
    );
  });

  test('a changed destination cannot reserve the same products again before an edit', async () => {
    await shippingCheckout();
    const retry = await placementPayload();
    retry.order.fulfillment = { type: 'SHIPPING', ...replacement };
    retry.order.metadata.fingerprint = revised;
    await assert.rejects(place(retry), /Existing checkout requires review/);
    // Splitting one product over two lines must still compare the total quantity.
    retry.items[0].quantity = 1;
    retry.items.push({ ...retry.items[0], id: randomUUID() });
    await assert.rejects(place(retry), /Existing checkout requires review/);
    assert.equal((await state()).quantity, 6);
  });

  test('one shipping correction preserves inventory, payment and order identity across retries', async () => {
    const { id, correct, payload } = await shippingCheckout();
    const before = await state();
    const associated = async () =>
      Promise.all(
        ['order_inventory_reservations', 'order_items', 'payments', 'order_email_outbox'].map(
          async (table) =>
            (await db.query('select * from public.' + table + ' where order_id=$1', [id])).rows
        )
      );
    const records = await associated();
    assert.equal(await correct(), 'updated');
    assert.equal(await correct(), 'review');
    const restored = await place(payload);
    assert.equal(restored.id, id);
    assert.deepEqual(restored.fulfillment, { type: 'SHIPPING', ...replacement });
    assert.equal(restored.metadata.fingerprint, revised);
    assert.equal(restored.payment.providerPaymentId, 'example');
    assert.equal(await checkoutCheck(id, 'a'.repeat(64))(randomUUID()), 'review');
    assert.equal(await checkoutCheck(id, revised)(), 'ready');
    assert.equal(await cancelBuyer(id, 'claim'), 'review');
    const retry = await placementPayload();
    retry.order.fulfillment = { type: 'SHIPPING', ...original };
    retry.order.metadata.fingerprint = 'c'.repeat(64);
    await assert.rejects(place(retry), /Existing checkout requires review/);
    assert.deepEqual(await associated(), records);
    assert.equal((await state()).quantity, before.quantity);
    assert.equal((await state()).count, before.count);
    assert.equal(await cancelBuyer(id, 'claim', { fingerprint: revised }), 'ready');
    assert.equal(await cancelBuyer(id, 'finish', { fingerprint: revised }), 'cancelled');
    assert.equal((await state()).quantity, 8);
    assert.ok((await place(retry)).id);
  });

  test('shipping rejects mismatched snapshots, browser roles, approval and cancellation races', async () => {
    const { id, correct } = await shippingCheckout();
    for (const role of ['anon', 'authenticated'])
      await assert.rejects(correct({}, role), /permission denied/);
    for (const change of [
      { user: ids.vendor },
      { store: randomUUID() },
      { id: randomUUID() },
      { intent: 'other' },
      { amount: 1 },
      { currency: 'CAD' },
      { fingerprint: revised },
      { old: replacement },
      { next: { ...replacement, status: 'PAID' } },
      { next: { ...replacement, address: {} } },
      { next: { ...replacement, recipientName: null } },
      { next: { ...replacement, address: { ...replacement.address, street: ' ' } } },
      { revised: null },
    ])
      assert.equal(await correct(change), 'review');
    assert.equal(await checkoutCheck(id, 'a'.repeat(64))(randomUUID()), 'ready');
    assert.equal(await correct(), 'busy');
    await db.query('update public.checkout_approvals set expires_at=now() where order_id=$1', [id]);
    assert.equal(await cancelBuyer(id, 'claim'), 'ready');
    assert.equal(await correct(), 'review');
    assert.equal((await state()).quantity, 6);
  });

  test('a paid checkout cannot be edited or block a genuinely new purchase', async () => {
    const { id, correct } = await shippingCheckout();
    const record = payment({
      order_id: id,
      provider_payment_id: 'example',
      provider_event_id: 'evt_shipping_paid',
    });
    await asRole('service_role', () =>
      db.query(
        "select public.reconcile_payment_outcome($1,'PLACED','PENDING','example','CONFIRMED',$2::jsonb)",
        [id, JSON.stringify(record)]
      )
    );
    assert.equal(await correct(), 'review');
    const saved = (
      await db.query('select payment,fulfillment from public.orders where id=$1', [id])
    ).rows[0];
    assert.equal(saved.payment.status, 'PAID');
    assert.deepEqual(saved.fulfillment, { type: 'SHIPPING', ...original });
    const fresh = await placementPayload();
    fresh.order.fulfillment = { type: 'SHIPPING', ...replacement };
    fresh.order.metadata.fingerprint = revised;
    assert.ok((await place(fresh)).id);
  });

  function cancelBuyer(id, step, overrides = {}, role = 'service_role') {
    const params = {
      buyer: ids.buyer,
      store: ids.store,
      intent: 'example',
      fingerprint: 'a'.repeat(64),
      amount: 2000,
      currency: 'USD',
      ...overrides,
    };
    return asRole(role, async () => {
      const { rows } = await db.query(
        'select public.buyer_checkout_cancellation($1,$2,$3,$4,$5,$6,$7,$8) as result',
        [
          id,
          params.buyer,
          params.store,
          params.intent,
          params.fingerprint,
          params.amount,
          params.currency,
          step,
        ]
      );
      return rows[0].result;
    });
  }

  test('the last reservation hides purchase eligibility until buyer cancellation releases stock', async () => {
    await db.exec(`update public.products set inventory='{"trackQuantity":true,"quantity":2}'`);
    const availability = () =>
      asRole(
        'service_role',
        async () =>
          (
            await db.query('select availability from public.catalog_products_v1 where id=$1', [
              ids.product,
            ])
          ).rows[0].availability
      );
    assert.equal(await availability(), 'AVAILABLE');
    const { id } = await pendingCheckout();
    assert.equal(await availability(), 'OUT_OF_STOCK');
    await asRole('service_role', () =>
      db.query(
        `select id from public.edit_catalog_product($1,$2,'{"name":"Widget"}','{"name":"Renamed"}')`,
        [ids.product, ids.store]
      )
    );
    assert.equal((await state()).quantity, 0);
    assert.equal(await cancelBuyer(id, 'claim'), 'ready');
    assert.equal(await availability(), 'OUT_OF_STOCK');
    assert.equal(await cancelBuyer(id, 'finish'), 'cancelled');
    assert.equal(await availability(), 'AVAILABLE');
    assert.equal((await state()).quantity, 2);
    assert.equal((await db.query('select name from public.products')).rows[0].name, 'Renamed');
  });

  test('editing tracking after a reservation keeps the count for cancellation and rejects stale saves', async () => {
    const before = { trackQuantity: true, quantity: 2, lowStockThreshold: 0 };
    await db.query('update public.products set inventory=$1 where id=$2', [
      JSON.stringify(before),
      ids.product,
    ]);
    const { id } = await pendingCheckout();
    const stock = async () =>
      (await db.query('select inventory from public.products where id=$1', [ids.product])).rows[0]
        .inventory;
    const change = (expected, inventory) =>
      asRole('service_role', () =>
        db.query('select id from public.edit_catalog_product($1,$2,$3,$4)', [
          ids.product,
          ids.store,
          JSON.stringify({ inventory: expected }),
          JSON.stringify({ inventory }),
        ])
      );
    const reserved = { ...before, quantity: 0 };
    const disabled = { ...reserved, trackQuantity: false };
    assert.deepEqual(await stock(), reserved);
    await assert.rejects(change(before, { ...before, quantity: 6 }), { code: '40001' });
    await change(reserved, disabled);
    assert.equal(await cancelBuyer(id, 'claim'), 'ready');
    assert.equal(await cancelBuyer(id, 'finish'), 'cancelled');
    assert.equal(await cancelBuyer(id, 'finish'), 'cancelled');
    await assert.rejects(change(disabled, reserved), { code: '40001' });
    const returned = { ...disabled, quantity: 2 };
    assert.deepEqual(await stock(), returned);
    await change(returned, before);
    assert.deepEqual(await stock(), before);
  });

  test('only a trusted caller with the exact buyer, store and purchase can request cancellation', async () => {
    const { id, check } = await pendingCheckout();
    for (const role of ['anon', 'authenticated']) {
      await assert.rejects(cancelBuyer(id, 'claim', {}, role), /permission denied/);
    }
    assert.equal(await cancelBuyer(id, 'inspect', { buyer: ids.vendor }), 'missing');
    assert.equal(await cancelBuyer(id, 'claim', { store: randomUUID() }), 'missing');
    for (const mismatch of [
      { intent: 'other' },
      { fingerprint: 'b'.repeat(64) },
      { amount: 20 },
      { currency: 'CAD' },
    ]) {
      assert.equal(await cancelBuyer(id, 'claim', mismatch), 'review');
    }
    assert.equal(await cancelBuyer(id, 'unknown'), 'review');
    assert.equal(await cancelBuyer(id, 'finish'), 'review');
    assert.equal(await check(), 'ready');
    assert.equal((await state()).quantity, 6);
  });

  test('approval and cancellation exclude each other and a lost cancellation reply is safe to retry', async () => {
    const { id, check } = await pendingCheckout();
    assert.equal(await cancelBuyer(id, 'inspect'), 'ready');
    assert.equal(await check(randomUUID()), 'ready');
    assert.equal(await cancelBuyer(id, 'claim'), 'busy');
    const scheduled = await asRole('service_role', () =>
      db.query(
        "select public.claim_stale_payment_cancellation($1,'PENDING','example') as claimed",
        [id]
      )
    );
    assert.equal(scheduled.rows[0].claimed, false);
    await db.query('update public.checkout_approvals set expires_at=now() where order_id=$1', [id]);
    assert.equal(await cancelBuyer(id, 'claim'), 'ready');
    assert.equal(await check(randomUUID()), 'review');
    assert.equal((await state()).quantity, 6);
    assert.equal(await cancelBuyer(id, 'claim'), 'ready');
    assert.equal(await cancelBuyer(id, 'finish', { buyer: ids.vendor }), 'missing');
    assert.equal(await cancelBuyer(id, 'finish'), 'cancelled');
    for (const step of ['inspect', 'claim', 'finish'])
      assert.equal(await cancelBuyer(id, step), 'cancelled');
    assert.equal(await check(), 'review');
    const { quantity, count } = await state();
    assert.equal(quantity, 8);
    assert.equal(count, 2);
    const result = await db.query(
      "select status,payment->>'status' as payment from public.orders where id=$1",
      [id]
    );
    assert.deepEqual(result.rows, [{ status: 'CANCELLED', payment: 'CANCELLED' }]);
    await assert.rejects(
      asRole('service_role', () =>
        db.query("select public.cancel_stale_order_safely_v2($1,'PLACED','PENDING','example')", [
          id,
        ])
      ),
      /conflict/
    );
    assert.equal((await state()).quantity, 8);
  });

  function finishCleanup(id, status = 'PENDING') {
    return asRole('service_role', () =>
      db.query("select public.cancel_stale_order_safely_v2($1,'PLACED',$2,'example') as units", [
        id,
        status,
      ])
    );
  }

  function reviewHold(id, intent = 'example', role = 'service_role') {
    return asRole(role, async () => {
      const result = await db.query(
        "select public.hold_unverified_checkout_payment($1,'PLACED','PENDING',$2) as held",
        [id, intent]
      );
      return result.rows[0].held;
    });
  }

  for (const first of ['cleanup', 'reconciliation', 'buyer']) {
    test(
      'one release and one cancellation event after a lost reply, first to finish is ' + first,
      async () => {
        const { id, observe } = await pendingCheckout();
        await db.query("update public.orders set created_at=now()-interval '4 days' where id=$1", [
          id,
        ]);
        assert.equal(await cancelBuyer(id, 'claim'), 'ready');
        assert.equal(await claimCleanup(id), true);
        if (first === 'reconciliation') {
          await observe('PENDING', 'CANCELLED', 'canceled');
          await assert.rejects(finishCleanup(id), /conflict/);
          assert.equal(await claimCleanup(id, 'CANCELLED'), true);
          assert.equal(Number((await finishCleanup(id, 'CANCELLED')).rows[0].units), 2);
        } else if (first === 'buyer') {
          assert.equal(await cancelBuyer(id, 'finish'), 'cancelled');
        } else {
          assert.equal(Number((await finishCleanup(id)).rows[0].units), 2);
        }
        await assert.rejects(finishCleanup(id), /conflict/);
        await assert.rejects(observe('PENDING', 'CANCELLED', 'canceled'), /conflict/);
        assert.equal(await cancelBuyer(id, 'inspect'), 'cancelled');
        assert.equal(await cancelBuyer(id, 'finish'), 'cancelled');
        assert.equal(await reviewHold(id), false);
        const ledger = await db.query(
          "select status, provider_payment_id, amount, currency from public.payments where order_id=$1 and status='CANCELLED'",
          [id]
        );
        assert.equal(ledger.rows.length, 1);
        const event = ledger.rows[0];
        assert.equal(event.provider_payment_id, 'example');
        assert.equal(Number(event.amount), 2000);
        assert.equal(event.currency, 'USD');
        assert.equal((await state()).quantity, 8);
        assert.equal((await state()).count, 2);
      }
    );
  }

  test('a delayed success cannot attach an intent that belongs to another order', async () => {
    const { id } = await pendingCheckout();
    const other = await placementPayload();
    other.order.metadata.fingerprint = 'b'.repeat(64);
    const second = await place(other);
    const deliver = (intent) =>
      asRole('service_role', () =>
        db.query(
          "select public.reconcile_payment_outcome($1,'PLACED','PENDING',null,'CONFIRMED',$2::jsonb)",
          [
            second.id,
            JSON.stringify(
              payment({
                order_id: second.id,
                provider_payment_id: intent,
                provider_event_id: 'evt_timeout_' + intent,
                metadata: { source: 'payment-webhook' },
              })
            ),
          ]
        )
      );
    await assert.rejects(deliver('example'), /ownership conflict/);
    await assert.rejects(
      asRole('service_role', () =>
        db.query("select public.attach_checkout_intent($1,$2,'stripe','example')", [
          second.id,
          ids.buyer,
        ])
      ),
      /ownership conflict/
    );
    const before = await db.query(
      "select status,payment->>'providerPaymentId' as intent from public.orders where id=$1",
      [second.id]
    );
    assert.deepEqual(before.rows, [{ status: 'PLACED', intent: null }]);
    assert.equal((await state()).count, 1);
    assert.equal((await state()).quantity, 4);
    await deliver('distinct');
    assert.equal(await cancelBuyer(id, 'inspect'), 'ready');
    const after = await db.query(
      "select status,payment->>'providerPaymentId' as intent from public.orders where id=$1",
      [second.id]
    );
    assert.deepEqual(after.rows, [{ status: 'CONFIRMED', intent: 'distinct' }]);
  });

  test('a missing checkout marker never turns an attached intent into a direct placement', async () => {
    const { id } = await pendingCheckout();
    assert.equal(await claimCleanup(id), true);
    await db.query("update public.orders set metadata=metadata-'paymentSetup' where id=$1", [id]);
    assert.equal(await claimCleanup(id), false);
    await assert.rejects(finishCleanup(id), /conflict/);
    assert.equal((await state()).quantity, 6);
    assert.equal((await state()).count, 1);
  });

  test('the original cleanup RPC still restores a direct cash order with no payment event', async () => {
    const payload = await placementPayload();
    payload.order.metadata.paymentSetup = 'not_started';
    payload.order.payment.method = 'CASH';
    const { id } = await place(payload);
    assert.equal((await state()).quantity, 6);
    await asRole('service_role', () =>
      db.query("select public.cancel_stale_order_safely($1,'PLACED','PENDING',null)", [id])
    );
    assert.equal((await state()).quantity, 8);
    assert.equal((await state()).count, 0);
  });

  test('cleanup must recheck the ledger and roll back the release if payment history cannot be saved', async () => {
    const { id } = await pendingCheckout();
    assert.equal(await claimCleanup(id), true);
    await db.query('update public.payments set amount=1 where order_id=$1', [id]);
    await assert.rejects(finishCleanup(id), /conflict/);
    await db.query('update public.payments set amount=2000 where order_id=$1', [id]);
    await db.exec(
      "alter table public.payments add constraint fail_test_cancel check(status <> 'CANCELLED')"
    );
    try {
      await assert.rejects(finishCleanup(id), /fail_test_cancel/);
      const result = await db.query(
        "select status, payment->>'status' as payment from public.orders where id=$1",
        [id]
      );
      assert.deepEqual(result.rows, [{ status: 'PLACED', payment: 'PENDING' }]);
      assert.equal((await state()).quantity, 6);
      assert.equal((await state()).count, 1);
    } finally {
      await db.exec('alter table public.payments drop constraint fail_test_cancel');
    }
    assert.equal(await cancelBuyer(id, 'finish'), 'cancelled');
    assert.equal((await state()).quantity, 8);
  });

  test('unverified payment evidence holds a claimed order until a matching paid receipt arrives', async () => {
    const { id, check } = await pendingCheckout();
    for (const role of ['anon', 'authenticated']) {
      await assert.rejects(reviewHold(id, 'example', role), /permission denied/);
      await assert.rejects(
        asRole(role, () =>
          db.query('select public.checkout_cancellation_state(null::public.orders)')
        ),
        /permission denied/
      );
    }
    assert.equal(await reviewHold(id, 'other'), false);
    assert.equal(await claimCleanup(id), true);
    assert.equal(await reviewHold(id), true);
    assert.equal(await reviewHold(id), false);
    const held = await db.query(
      "select payment->>'status' as payment, status from public.orders where id=$1",
      [id]
    );
    assert.deepEqual(held.rows, [{ payment: 'REVIEW_REQUIRED', status: 'PLACED' }]);
    const record = await db.query(
      "select provider_payment_id, metadata->>'reason' as reason from public.payments where order_id=$1 and status='REVIEW_REQUIRED'",
      [id]
    );
    assert.deepEqual(record.rows, [
      { provider_payment_id: 'example', reason: 'unverified-provider-evidence' },
    ]);
    assert.equal(await check(randomUUID()), 'review');
    assert.equal(await cancelBuyer(id, 'finish'), 'review');
    await assert.rejects(finishCleanup(id), /conflict/);
    assert.equal((await state()).quantity, 6);
    const receipt = payment({
      order_id: id,
      provider_payment_id: 'example',
      provider_event_id: 'evt_verified',
    });
    await asRole('service_role', () =>
      db.query(
        "select public.reconcile_payment_outcome($1,'PLACED','REVIEW_REQUIRED','example','CONFIRMED',$2::jsonb)",
        [id, JSON.stringify(receipt)]
      )
    );
    assert.equal(await reviewHold(id), false);
    assert.equal(await cancelBuyer(id, 'finish'), 'verify');
    assert.equal((await state()).quantity, 6);
  });

  test('a payment that wins the race prevents cancellation and stock release', async () => {
    const { id } = await pendingCheckout();
    assert.equal(await cancelBuyer(id, 'claim'), 'ready');
    const record = payment({
      order_id: id,
      provider_payment_id: 'example',
      provider_event_id: 'evt_paid_first',
    });
    await asRole('service_role', () =>
      db.query(
        "select public.reconcile_payment_outcome($1,'PLACED','PENDING','example','CONFIRMED',$2::jsonb)",
        [id, JSON.stringify(record)]
      )
    );
    assert.equal(await cancelBuyer(id, 'finish'), 'verify');
    assert.equal((await state()).quantity, 6);
  });

  test('an interrupted cancellation can finish after reconciliation without a second ledger entry', async () => {
    const { id, observe } = await pendingCheckout();
    await db.query("update public.orders set created_at = now() - interval '4 days' where id=$1", [
      id,
    ]);
    assert.equal(await cancelBuyer(id, 'claim'), 'ready');
    await observe('PENDING', 'CANCELLED', 'canceled');
    assert.equal(await cancelBuyer(id, 'inspect'), 'recorded');
    assert.equal(await cancelBuyer(id, 'claim'), 'recorded');
    assert.equal(await cancelBuyer(id, 'finish'), 'cancelled');
    assert.equal((await state()).count, 2);
    assert.equal((await state()).quantity, 8);
  });

  test('an expired reservation needs proof and cannot be released on inconsistent evidence', async () => {
    const { id, observe } = await pendingCheckout();
    await db.query("update public.orders set created_at=now()-interval '4 days' where id=$1", [id]);
    await observe('PENDING', 'PROCESSING', 'requires_action');
    assert.equal(await cancelBuyer(id, 'claim'), 'review');
    assert.equal((await state()).quantity, 6);
    await observe('PROCESSING', 'PENDING', 'requires_payment_method');
    assert.equal(await cancelBuyer(id, 'claim'), 'ready');
    for (const change of [
      "update public.payments set status='PAID' where order_id=$1 and status='INITIATED'",
      'update public.payments set amount=1 where order_id=$1',
      'delete from public.order_inventory_reservations where order_id=$1',
      "update public.orders set metadata=metadata-'fingerprint' where id=$1",
    ]) {
      await db.exec('begin');
      try {
        await db.query(change, [id]);
        assert.equal(await cancelBuyer(id, 'finish'), 'review');
        const scheduled = await asRole('service_role', () =>
          db.query(
            "select public.claim_stale_payment_cancellation($1,'PENDING','example') as claimed",
            [id]
          )
        );
        assert.equal(scheduled.rows[0].claimed, false);
        assert.equal((await state()).quantity, 6);
      } finally {
        await db.exec('rollback');
      }
    }
    await db.query("update public.products set inventory=inventory-'quantity' where id=$1", [
      ids.product,
    ]);
    await assert.rejects(cancelBuyer(id, 'finish'), /No inventory quantity/);
    assert.equal((await state()).count, 3);
    await db.query(
      'update public.products set inventory=inventory || \'{"quantity":6}\'::jsonb where id=$1',
      [ids.product]
    );
    assert.equal(await cancelBuyer(id, 'finish'), 'cancelled');
    assert.equal((await state()).quantity, 8);
  });

  test('commerce guards, atomic provider link and durable event relay', verifyCommerceGuards);
  test('a reconciled payment can resume and claim one approval after interrupted authentication', async () => {
    const { id, check, observe } = await pendingCheckout();
    assert.equal(await check(), 'ready');
    assert.equal(await check(randomUUID()), 'ready');
    // Worker event IDs are stable even if authentication is interrupted twice.
    for (let cycle = 0; cycle < 2; cycle++) {
      await observe('PENDING', 'PROCESSING', 'requires_action');
      assert.equal(await check(), 'review');
      assert.equal(await check(randomUUID()), 'review');
      await observe('PROCESSING', 'PENDING', 'requires_payment_method');
      assert.equal(await check(randomUUID()), 'busy');
      await db.query('update public.checkout_approvals set expires_at=now() where order_id=$1', [id]);
      assert.equal(await check(), 'ready');
      assert.equal(await check(randomUUID()), 'ready');
      assert.equal(await check(randomUUID()), 'busy');
    }
    const { quantity, count } = await state();
    assert.equal(quantity, 6);
    assert.equal(count, 3); // One attachment and two distinct observations.
  });

  test('retry requires consistent worker evidence and no conflicting receipt', async () => {
    const { id, check, observe } = await pendingCheckout();
    await observe('PENDING', 'PROCESSING', 'requires_action');
    await observe('PROCESSING', 'PENDING', 'requires_payment_method');
    assert.equal(await check(), 'ready');

    // Corrupt one piece of the same history at a time, keeping the summary pending.
    const pending = (assignment) =>
      `update public.payments set ${assignment} where order_id=$1 and status='PENDING'`;
    const processing = (assignment) =>
      `update public.payments set ${assignment} where order_id=$1 and status='PROCESSING'`;
    for (const change of [
      "delete from public.payments where order_id=$1 and status='PENDING'",
      pending('provider_event_id=null'),
      pending('provider_payment_id=null'),
      pending('amount=1'),
      pending("currency='CAD'"),
      pending("metadata=metadata-'source'"),
      pending("metadata=metadata-'rawStatus'"),
      pending("metadata=jsonb_set(metadata,'{rawStatus}',to_jsonb('processing'::text))"),
      processing("provider_event_id='another-event'"),
      processing("metadata=metadata-'source'"),
      processing("metadata=metadata-'rawStatus'"),
      processing("status='PAID'"),
      processing("status='PARTIALLY_PAID'"),
      processing("status='REVIEW_REQUIRED'"),
      processing("status='CANCELLED'"),
      processing("status='REFUNDED'"),
    ]) {
      await db.exec('begin');
      try {
        await db.query(change, [id]);
        assert.equal(await check(), 'review', change);
        assert.equal(await check(randomUUID()), 'review', change);
      } finally {
        await db.exec('rollback');
      }
    }
  });
});

function checkoutCheck(orderId, fingerprint) {
  return async (approval = null, previous = null, user = ids.buyer, role = 'service_role') =>
    asRole(role, async () => {
      const { rows } = await db.query(
        "select public.check_checkout_payment($1,$2,$3,'example',$4,2000,'USD',$5,$6) as result",
        [orderId, user, ids.store, fingerprint, approval, previous]
      );
      return rows[0].result;
    });
}

async function claimCleanup(id, status = 'PENDING') {
  const result = await asRole('service_role', () =>
    db.query('select public.claim_stale_payment_cancellation($1,$2,$3) as acquired', [
      id, status, 'example',
    ])
  );
  return result.rows[0].acquired;
}

async function pendingCheckout() {
  const payload = await placementPayload();
  const fingerprint = 'a'.repeat(64);
  payload.order.metadata.fingerprint = fingerprint;
  const { id } = await place(payload);
  await asRole('service_role', () =>
    db.query("select public.attach_checkout_intent($1,$2,'stripe','example')", [id, ids.buyer])
  );
  const observe = (prior, status, rawStatus) => {
    const record = payment({
      order_id: id,
      provider_payment_id: 'example',
      provider_event_id: 'reconciliation:example:' + status,
      status,
      metadata: { source: 'payment-reconciliation', rawStatus },
    });
    return asRole('service_role', () =>
      db.query(
        "select public.reconcile_payment_outcome($1,'PLACED',$2,'example','PLACED',$3::jsonb)",
        [id, prior, JSON.stringify(record)]
      )
    );
  };
  return { id, check: checkoutCheck(id, fingerprint), observe };
}

async function verifyCommerceGuards() {
  // Exclude the fixture order inserted by beforeEach from the placement assertions.
  await db.query('delete from public.order_email_outbox where order_id=$1', [ids.order]);
  const payload = await placementPayload();
  payload.order.metadata = { paymentSetup: 'started', fingerprint: 'a'.repeat(64) };
  await db.exec('update public.stores set is_active=false');
  await assert.rejects(place(payload), /Store is no longer active/);
  assert.equal((await state()).quantity,8);
  await db.exec('update public.stores set is_active=true');
  await db.exec('update public.products set is_active=false');
  await assert.rejects(place(payload), /Catalog changed/);
  await db.exec('update public.products set is_active=true');
  for (const change of [
    { variant_id: randomUUID() },
    { unit_price_amount: 99 },
    { unit_price_currency: 'CAD' },
  ]) {
    await assert.rejects(
      place({ ...payload, items: [{ ...payload.items[0], ...change }] }),
      /Catalog changed/
    );
  }
  assert.equal((await state()).quantity, 8);
  assert.equal((await db.query('select * from public.order_email_outbox')).rows.length, 0);
  const placed = await place(payload);
  await assert.rejects(
    place({ ...payload, order: { ...payload.order, user_id: ids.vendor } }),
    /identity conflict/
  );
  await assert.rejects(
    asRole('authenticated', () =>
      db.query("update public.orders set status='CONFIRMED' where id=$1", [placed.id])
    ),
    /permission denied/
  );
  assert.equal((await place(payload)).id, placed.id);
  assert.equal((await state()).quantity, 6);
  const link = (intent) =>
    asRole('service_role', () =>
      db.query("select public.attach_checkout_intent($1,$2,'stripe',$3)", [
        placed.id,
        ids.buyer,
        intent,
      ])
    );
  await link('example');
  await link('example');
  await verifyCheckoutRecovery(placed.id, payload);
  await assert.rejects(
    db.query(`update public.orders set payment=payment||'{"status":"PAID"}',status='CONFIRMED' where id=$1`,[placed.id]),
    /Payment-aware/);
  await assert.rejects(link('different'), /Conflicting/);
  assert.equal((await state()).count, 1);
  for (const status of ['CONFIRMED', 'CANCELLED', 'REFUNDED'])
    await assert.rejects(
      db.query('update public.orders set status=$1 where id=$2', [status, placed.id]),
      /Payment-aware/
    );
  const claim = () =>
    asRole('service_role', () => db.query('select * from public.claim_order_emails()'));
  assert.equal((await claim()).rows.length, 1);
  assert.equal((await claim()).rows.length, 0);
  await db.exec('update public.order_email_outbox set next_delivery=now()');
  assert.equal((await claim()).rows.length, 1);

  await reconcile();
  const revenue = async () =>
    asRole('authenticated', () =>
      db.query('select * from public.vendor_paid_totals($1)', [ids.store])
    );
  assert.equal((await revenue()).rows.length, 0);
  await db.exec(
    `create or replace function auth.uid() returns uuid language sql stable as $$ select '${ids.vendor}'::uuid $$;`
  );
  assert.deepEqual((await revenue()).rows, [{ currency: 'USD', amount: '2000' }]);
  await db.query("update public.orders set status='PROCESSING' where id=$1",[ids.order]);
  const legacy=randomUUID();
  await db.query(`insert into public.orders (id, store_id, user_id, reference_id, status, subtotal_amount, subtotal_currency, total_amount, total_currency, payment)
     select $1,store_id,user_id,'LEGACY','PARTIALLY_REFUNDED',subtotal_amount,subtotal_currency,total_amount,total_currency,payment from public.orders where id=$2`,[legacy,ids.order]);
  await assert.rejects(db.query("update public.orders set status='COMPLETED' where id=$1",[legacy]), /Payment-aware/);
  assert.deepEqual((await revenue()).rows, [{ currency: 'USD', amount: '2000' }]);
  await assert.rejects(
    asRole('authenticated', () => db.query('select * from public.claim_order_emails()')),
    /permission denied/
  );
  await assert.rejects(
    db.query("select public.cancel_stale_order_safely_v2($1,'PLACED','PENDING','example')", [placed.id]),
    /conflict/
  );
  assert.equal(await claimCleanup(placed.id), false);
  await db.query('update public.checkout_approvals set expires_at=now() where order_id=$1', [placed.id]);
  assert.equal(await claimCleanup(placed.id), true);
  const released = await db.query(
    "select public.cancel_stale_order_safely_v2($1,'PLACED','PENDING','example') as units",
    [placed.id]
  );
  assert.equal(Number(released.rows[0].units), 2);
  assert.equal((await state()).quantity, 8);
  await assert.rejects(
    db.query("select public.cancel_stale_order_safely_v2($1,'PLACED','PENDING','example')", [
      placed.id,
    ]),
    /conflict/
  );
  assert.equal((await state()).quantity, 8);
}

async function verifyCheckoutRecovery(orderId, payload) {
  // Another device lost its browser attempt and tried a fresh purchase.
  const other = await placementPayload();
  other.order.metadata = payload.order.metadata;
  await assert.rejects(place(other), /Existing checkout requires review/);
  assert.equal((await state()).quantity, 6);
  assert.equal((await place(payload)).id, orderId);
  const check = checkoutCheck(orderId, payload.order.metadata.fingerprint);
  for (const role of ['anon', 'authenticated']) {
    await assert.rejects(check(null, null, ids.buyer, role), /permission denied/);
    await assert.rejects(asRole(role, () => db.query('select * from public.checkout_approvals')), /permission denied/);
  }
  assert.equal(await check(randomUUID(), null, ids.vendor), 'review');
  assert.equal(await check(), 'ready');
  assert.equal((await db.query('select * from public.checkout_approvals')).rows.length, 0);
  const first = randomUUID();
  assert.equal(await check(first), 'ready');
  assert.equal(await check(), 'busy');
  assert.equal(await check(randomUUID()), 'busy');
  assert.equal(await check(randomUUID(), randomUUID()), 'busy');
  assert.equal(await check(randomUUID(), first), 'ready');
  assert.equal(await check(randomUUID(), first), 'busy');
  await db.exec("update public.checkout_approvals set expires_at = now() - interval '1 second'");
  assert.equal(await check(), 'ready');
  await db.query('insert into public.stale_payment_cancellations values ($1)', [orderId]);
  assert.equal(await check(randomUUID()), 'review');
  await db.query('delete from public.stale_payment_cancellations where order_id=$1', [orderId]);
  await db.query('update public.order_inventory_reservations set reserved_quantity=1 where order_id=$1', [orderId]);
  assert.equal(await check(randomUUID()), 'review');
  await db.query('update public.order_inventory_reservations set reserved_quantity=2 where order_id=$1', [orderId]);
  await db.query('update public.payments set amount=1 where order_id=$1',[orderId]);
  assert.equal(await check(randomUUID()), 'review');
  await db.query('update public.payments set amount=2000 where order_id=$1',[orderId]);
  await db.query("update public.orders set created_at=now()-interval '72 hours' where id=$1",[orderId]);
  assert.equal(await check(randomUUID()), 'review');
  await db.query('update public.orders set created_at=now() where id=$1',[orderId]);
  assert.equal(await check(randomUUID()), 'ready');
}
