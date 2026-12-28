import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { install } from './fixtures/install.mjs';

// Each customer buys from BOTH stores. Buyer and vendor visibility must give
// different sets even when the stores issue identical reference numbers.
async function seed(db) {
  const buyers = [randomUUID(), randomUUID()];
  const shops = [];
  for (const buyer of buyers) {
    await db.query('insert into auth.users(id,email) values ($1,$2)', [
      buyer,
      buyer + '@example.test',
    ]);
  }
  for (const price of [1250, 4400]) {
    const vendor = randomUUID();
    const store = randomUUID();
    const product = randomUUID();
    const orders = [randomUUID(), randomUUID()];
    await db.query(
      `insert into auth.users(id,email,raw_user_meta_data) values($1,$2,'{"role":"Vendor"}')`,
      [vendor, vendor + '@example.test']
    );
    await db.query(
      `insert into public.stores(id,vendor_profile_id,name,slug,is_active)
       select $1,id,'Shop',$2,true from public.vendor_profiles where user_id=$3`,
      [store, 'shop-' + price, vendor]
    );
    await db.query(
      `insert into public.products(id,store_id,name,slug,price_amount,price_currency)
       values($1,$2,'Tea','tea',$3,'CAD')`,
      [product, store, price]
    );
    for (const [i, buyer] of buyers.entries()) {
      await db.query(
        `insert into public.orders(id,store_id,user_id,reference_id,status,subtotal_amount,
          subtotal_currency,total_amount,total_currency,payment,fulfillment)
         values($1,$2,$3,$4,'CONFIRMED',$5,'CAD',$5,'CAD',$6,'{"type":"SHIPPING"}')`,
        [
          orders[i],
          store,
          buyer,
          'ORD-' + i,
          price,
          JSON.stringify({
            method: 'STRIPE',
            status: 'PAID',
            provider: 'stripe',
            providerPaymentId: 'fixture-' + orders[i],
            amount_value: String(price),
            amount_currency: 'CAD',
          }),
        ]
      );
      await db.query(
        `insert into public.order_items(order_id,product_id,product_name,quantity,unit_price_amount,
          unit_price_currency,subtotal_amount,subtotal_currency,total_amount,total_currency)
         values($1,$2,'Tea',1,$3,'CAD',$3,'CAD',$3,'CAD')`,
        [orders[i], product, price]
      );
    }
    shops.push({ vendor, store, orders, price });
  }
  await db.exec(`
    update public.stores set address = jsonb_build_object('street', slug, 'postalCode', 'A1A1A1');

    insert into public.payments(order_id, store_id, provider, provider_payment_id, method, status, amount, currency)
    select id,store_id,'stripe',payment->>'providerPaymentId','STRIPE','PAID',total_amount,total_currency
    from public.orders;

    -- Model Supabase's role grants only in this disposable database. Exercise
    -- row policies even if the fixture otherwise lacks table permissions.
    grant usage on schema auth to anon, authenticated;
    grant select on public.stores, public.vendor_profiles, public.orders,
      public.order_items, public.payments to anon, authenticated;
    grant update(status) on public.orders to authenticated;
    create or replace function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('test.viewer', true),'')::uuid $$;
  `);
  return { buyers, shops };
}

test('the migrated database isolates orders, lines, payments and paid totals', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await install(db);
  const { buyers, shops } = await seed(db);

  async function verify(viewer, expected, ownShop) {
    await db.transaction(async (tx) => {
      const rows = async (sql, args = []) => (await tx.query(sql, args)).rows;
      await rows("select set_config('test.viewer',$1,true)", [viewer ?? '']);
      await tx.exec(viewer ? 'set local role authenticated' : 'set local role anon');
      // No client-side filters. Only RLS determines the visible rows.
      const ids = expected
        .slice()
        .sort()
        .map((id) => ({ id }));
      assert.deepEqual(
        await rows('select id from public.stores'),
        ownShop ? [{ id: ownShop }] : []
      );
      assert.deepEqual(await rows('select id from public.orders order by id'), ids);
      assert.deepEqual(
        await rows('select order_id as id from public.order_items order by order_id'),
        ids
      );
      assert.deepEqual(await rows('select id from public.payments'), []);
      if (viewer) {
        for (const { store, price } of shops) {
          assert.deepEqual(
            await rows('select * from public.vendor_paid_totals($1)', [store]),
            store === ownShop ? [{ currency: 'CAD', amount: String(2 * price) }] : []
          );
          assert.deepEqual(
            await rows('select * from public.vendor_paid_revenue($1,null,null)', [store]),
            store === ownShop
              ? [{ currency: 'CAD', amount: String(2 * price), previous_amount: '0' }]
              : []
          );
        }
        // Fulfillment must go through the service, including for the owner.
        assert.deepEqual(
          await rows("update public.orders set status='PROCESSING' returning id"),
          []
        );
      }
    });
  }

  await t.test('anonymous readers see no orders, ledger entries or revenue', async () => {
    await verify(null, []);
    for (const query of [
      "select public.buyer_store(jsonb_populate_record(null::public.orders, jsonb_build_object('id', $1::uuid)))",
      'select * from public.vendor_paid_totals($1)',
      'select * from public.vendor_paid_revenue($1,null,null)',
    ]) {
      await assert.rejects(
        db.transaction(async (tx) => {
          await tx.exec('set local role anon');
          await tx.query(query, [shops[0].store]);
        }),
        { code: '42501' }
      );
    }
  });
  await t.test('each buyer sees only their own purchases across both stores', async () => {
    for (const [i, buyer] of buyers.entries())
      await verify(
        buyer,
        shops.map((s) => s.orders[i])
      );
  });
  await t.test('each vendor sees only its store, lines and paid total', async () => {
    for (const shop of shops) await verify(shop.vendor, shop.orders, shop.store);
  });
  await t.test(
    'only the actual buyer can read the invoice store, even after the store closes',
    async () => {
      const { store, orders } = shops[0];
      await db.transaction(async (tx) => {
        await tx.query('update public.stores set is_active=false where id=$1', [store]);
        await tx.query("select set_config('test.viewer',$1,true)", [buyers[0]]);
        await tx.exec('set local role authenticated');
        const { rows } = await tx.query(
          "select o.buyer_store->>'name' as name, public.buyer_store(o) as seller from public.orders o where id=$1",
          [orders[0]]
        );
        const seller = {
          name: 'Shop',
          email: null,
          address: { street: 'shop-1250', postalCode: 'A1A1A1' },
        };
        assert.deepEqual(rows, [{ name: 'Shop', seller }]);
        const lookup = async (id) =>
          (
            await tx.query(
              'select public.buyer_store(jsonb_populate_record(null::public.orders, $1::jsonb)) as seller',
              [JSON.stringify({ id, user_id: buyers[0], store_id: shops[1].store })]
            )
          ).rows[0].seller;
        assert.equal(await lookup(orders[1]), null);
        assert.deepEqual(await lookup(orders[0]), seller);
      });
    }
  );
  const { rows } = await db.query('select status from public.orders');
  assert.deepEqual(rows, Array(4).fill({ status: 'CONFIRMED' }));

  await t.test(
    'paid revenue compares UTC dates by first matching receipt and currency',
    async () => {
      const { orders, store, vendor } = shops[0];
      await db.query(
        `update public.payments set created_at = case when order_id = $1
         then timestamptz '2026-02-27 00:00Z' else timestamptz '2026-02-28 23:59:59.999999Z' end
       where store_id = $2`,
        [orders[0], store]
      );
      // Neither an earlier mismatched amount nor a later duplicate moves the sale.
      await db.query(
        `insert into public.payments(order_id,store_id,provider,provider_payment_id,method,status,amount,currency,created_at)
         select order_id,store_id,provider,provider_payment_id,method,status,amount+extra,currency,stamp
         from public.payments cross join (values
           (1, timestamptz '2026-01-01 00:00Z'), (0, timestamptz '2026-03-02 12:00Z')
         ) receipt(extra,stamp) where order_id = $1`,
        [orders[0]]
      );
      await db.query(
        `with sales as (
         insert into public.orders(store_id,user_id,reference_id,status,subtotal_amount,
           subtotal_currency,total_amount,total_currency,payment)
         select store_id,user_id,s,s::public.order_status,750,'USD',750,'USD',
           payment || jsonb_build_object('providerPaymentId',s,'amount_currency','USD','amount_value','750')
         from public.orders cross join unnest(array['CONFIRMED','CANCELLED','REFUNDED','PARTIALLY_REFUNDED']) s
         where id = $1 returning *
       )
       insert into public.payments(order_id,store_id,provider,provider_payment_id,method,status,amount,currency,created_at)
       select id,store_id,'stripe',reference_id,'STRIPE','PAID',total_amount,total_currency,'2026-03-01 00:00Z'
       from sales`,
        [orders[0]]
      );
      await db.transaction(async (tx) => {
        await tx.query("select set_config('test.viewer',$1,true)", [vendor]);
        await tx.exec("set local role authenticated; set local time zone 'America/Halifax'");
        const revenue = async (from, to) =>
          (await tx.query('select * from public.vendor_paid_revenue($1,$2,$3)', [store, from, to]))
            .rows;
        assert.deepEqual(await revenue('2026-03-01', '2026-03-02'), [
          { currency: 'CAD', amount: '0', previous_amount: '2500' },
          { currency: 'USD', amount: '750', previous_amount: '0' },
        ]);
        assert.deepEqual(await revenue('2026-02-28', '2026-02-28'), [
          { currency: 'CAD', amount: '1250', previous_amount: '1250' },
        ]);
        assert.deepEqual(await revenue('2026-03-03', '2026-03-03'), []);
      });
    }
  );
});
