import assert from 'node:assert/strict';
import { install } from '../../../test/db/fixtures/install.mjs';
import { countCall } from './measure.mjs';

export const id = (group, index) =>
  `0000000${group}-0000-4000-8000-${String(index).padStart(12, '0')}`;

export async function seed(db, checkouts) {
  await install(db);
  // Two vendors, two stores, ten history buyers per store, 50 orders per buyer.
  // Distinct timestamps make the expected order of every page unambiguous.
  await db.exec(`
    create function pg_temp.fixture_id(g int, i int) returns uuid language sql immutable as $$
      select ('0000000' || g || '-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid
    $$;
    insert into auth.users(id,email,raw_user_meta_data)
      select pg_temp.fixture_id(1,i), 'vendor-' || i || '@example.test',
             '{"role":"Vendor","business_name":"Demo"}'::jsonb
      from generate_series(0,1) i;
    insert into auth.users(id,email)
      select pg_temp.fixture_id(2,i), 'buyer-' || i || '@example.test'
      from generate_series(0,19) i;
    insert into public.stores(id,vendor_profile_id,name,slug,is_active)
      select pg_temp.fixture_id(3,i), v.id, 'Shop ' || i, 'shop-' || i, true
      from generate_series(0,1) i join public.vendor_profiles v on v.user_id=pg_temp.fixture_id(1,i);
    insert into public.products(id,store_id,name,slug,price_amount,price_currency,inventory)
      select pg_temp.fixture_id(4,i), pg_temp.fixture_id(3,i/2), 'Item ' || i, 'item-' || i,
             case when i%2=0 then 1250 else 750 end, 'CAD', '{"trackQuantity":true,"quantity":1000}'::jsonb
      from generate_series(0,3) i;
    insert into public.orders(id,store_id,user_id,reference_id,status,subtotal_amount,
                              subtotal_currency,total_amount,total_currency,payment,fulfillment,created_at)
      select pg_temp.fixture_id(5,i), pg_temp.fixture_id(3,i%2), pg_temp.fixture_id(2,i%20),
             'HIST-' || i, 'COMPLETED', 3250, 'CAD', 3250, 'CAD',
             '{"method":"STRIPE","status":"PAID","amount_value":"3250","amount_currency":"CAD"}'::jsonb,
             '{"type":"SHIPPING"}'::jsonb, timestamptz '2025-01-01 00:00:00Z' + i * interval '1 minute'
      from generate_series(0,999) i;
    insert into public.order_items(id,order_id,product_id,product_name,quantity,unit_price_amount,
                                   unit_price_currency,subtotal_amount,subtotal_currency,total_amount,total_currency)
      select pg_temp.fixture_id(6,2*i+j), pg_temp.fixture_id(5,i), p.id, p.name, 2-j, p.price_amount,
             'CAD', (2-j)*p.price_amount, 'CAD', (2-j)*p.price_amount, 'CAD'
      from generate_series(0,999) i cross join generate_series(0,1) j
      join public.products p on true where p.id=pg_temp.fixture_id(4,2*(i%2)+j);
  `);
  await db.query(
    `insert into auth.users(id,email)
    select pg_temp.fixture_id(7,i), 'checkout-' || i || '@example.test'
    from generate_series(0,$1::int-1) i`,
    [checkouts]
  );
  await db.exec('analyze public.orders; analyze public.order_items; set role service_role');
}

// A deliberately narrow in-process substitute for the PostgREST transport.
// Every supported read/RPC executes one PostgreSQL statement. Reject unknown
// query shapes so a repository change cannot silently benchmark a cheaper path.
export function localClient(db) {
  async function query(sql, args) {
    countCall('database');
    return (await db.query(sql, args)).rows;
  }

  const items =
    '(select jsonb_agg(i) from public.order_items i where i.order_id=o.id) as order_items';
  return {
    from(table) {
      const filters = {};
      let fields, options, sort, page, limit;
      return {
        select(columns, opts) {
          fields = columns;
          options = opts;
          return this;
        },
        eq(key, value) {
          filters[key] = value;
          return this;
        },
        in(key, values) {
          assert.equal(key, 'id');
          filters.ids = values;
          return this;
        },
        order(key, opts) {
          sort = [key, opts];
          return this;
        },
        range(start, end) {
          page = [start, end];
          return this;
        },
        limit(value) {
          limit = value;
          return this;
        },
        async maybeSingle() {
          assert.equal(limit, 1);
          assert.deepEqual([options, sort, page], [undefined, undefined, undefined]);
          const reads = {
            stores: [
              '*, vendor_profiles!inner(business_name)',
              'id',
              `select s.*, jsonb_build_object('business_name', v.business_name) as vendor_profiles
               from public.stores s join public.vendor_profiles v on v.id=s.vendor_profile_id where s.id=$1`,
            ],
            vendor_profiles: [
              '*',
              'user_id',
              'select * from public.vendor_profiles where user_id=$1',
            ],
            orders: [
              '*, order_items(*)',
              'id',
              `select o.*, ${items} from public.orders o where o.id=$1`,
            ],
          };
          const [expected, key, sql] = reads[table];
          assert.equal(fields, expected);
          assert.deepEqual(Object.keys(filters), [key]);
          const rows = await query(sql + ' limit 1', [filters[key]]);
          return { data: rows[0] ?? null };
        },
        async returns() {
          assert.equal(limit, undefined);
          if (table === 'products') {
            assert.equal(fields, '*, stores!inner(is_active)');
            assert.deepEqual([options, sort, page], [undefined, undefined, undefined]);
            assert.deepEqual(filters, {
              store_id: filters.store_id,
              'stores.is_active': true,
              is_active: true,
              ids: filters.ids,
            });
            return {
              data: await query(
                `select p.* from public.products p join public.stores s on s.id=p.store_id
               where p.store_id=$1 and s.is_active and p.is_active and p.id=any($2::uuid[])`,
                [filters.store_id, filters.ids]
              ),
            };
          }
          assert.equal(table, 'orders');
          assert.equal(fields, '*, order_items(*)');
          assert.deepEqual(options, { count: 'exact' });
          assert.deepEqual(sort, ['created_at', { ascending: false }]);
          const key = 'store_id' in filters ? 'store_id' : 'user_id';
          assert.deepEqual(Object.keys(filters), [key]);
          const [start, end] = page;
          // Page the orders before aggregating their lines. Skipped rows still
          // count toward the total but do not require loading their items.
          const data = await query(
            `select o.*, ${items} from (
               select *, count(*) over()::int as page_total from public.orders
               where ${key}=$1 order by created_at desc limit $2 offset $3
             ) o order by o.created_at desc`,
            [filters[key], end - start + 1, start]
          );
          assert.ok(data.length, 'fixture expects a nonempty page');
          return { data, count: data[0].page_total };
        },
      };
    },
    async rpc(name, params) {
      assert.ok(
        ['place_order_atomic_v3', 'attach_checkout_intent', 'check_checkout_payment'].includes(name)
      );
      // Use named arguments just like the repositories. Restrict SQL identifiers
      // and pass the values (including JSON arrays) separately.
      const args = Object.keys(params).map((key, i) => {
        assert.match(key, /^p_[a-z_]+$/);
        return `${key} => $${i + 1}`;
      });
      const values = Object.values(params).map((v) =>
        v && typeof v === 'object' ? JSON.stringify(v) : v
      );
      const [result] = await query(`select public.${name}(${args.join(',')}) as data`, values);
      return result;
    },
  };
}
