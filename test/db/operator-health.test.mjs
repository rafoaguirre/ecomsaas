import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { install } from './fixtures/install.mjs';

test('only service access can read operator counts, without claiming work or returning records', async () => {
  const db = new PGlite();
  const report = async () =>
    (await db.query('select public.operator_health_v1() as counts')).rows[0].counts;
  try {
    await install(db);
    for (const role of ['anon', 'authenticated']) {
      await db.exec('set role ' + role);
      await assert.rejects(report(), /permission denied/);
      await db.exec('reset role');
    }
    await db.exec('set role service_role');
    assert.ok(Object.values(await report()).every((n) => n === 0));
    await db.exec('reset role');
    // Fix now() for the exact lease, setup, dispatch and stale order boundaries.
    await db.exec(`
      begin;
      insert into auth.users(email, raw_user_meta_data) values
        ('seller@example.test','{"role":"Vendor","business_name":"Sample"}'),
        ('buyer@example.test','{"role":"Customer"}');
      insert into public.stores(vendor_profile_id,name,slug)
        select id,'Sample','sample' from public.vendor_profiles;
      insert into public.orders(store_id,user_id,reference_id,subtotal_amount,subtotal_currency,
        total_amount,total_currency,status,payment,created_at)
      select s.id,u.id,v.ref,250,'CAD',250,'CAD',v.state::public.order_status,
        jsonb_strip_nulls(jsonb_build_object('method',v.method,'status',v.payment,
          'provider',case when v.intent is not null then 'stripe' end,'providerPaymentId',v.intent)),
        now()-v.age::interval
      from public.stores s cross join auth.users u cross join (values
        ('unlinked','PLACED','STRIPE','PENDING',null,'5 minutes'),
        ('fresh','PLACED','STRIPE','PENDING',null,'299 seconds'),
        ('cash','PLACED','CASH','PENDING',null,'5 days'),
        ('stale','PLACED','STRIPE','PROCESSING','attached','72 hours'),
        ('cancelled','CANCELLED','STRIPE','CANCELLED',null,'6 days'),
        ('webhook','PLACED','STRIPE','PENDING','webhook','1 hour'),
        ('declined','PLACED','STRIPE','FAILED','declined','1 hour'),
        ('review','PLACED','STRIPE','REVIEW_REQUIRED','review','1 hour'),
        ('matched','CONFIRMED','STRIPE','PAID','matched','1 hour'),
        ('wrong','CONFIRMED','STRIPE','PAID','wrong','1 hour'),
        ('missing','CONFIRMED','STRIPE','PAID',null,'1 hour')
      ) v(ref,state,method,payment,intent,age) where u.email='buyer@example.test';
      insert into public.payments(order_id,store_id,provider,provider_payment_id,method,status,amount,currency)
        select id,store_id,'stripe',reference_id,'STRIPE','PAID',250,
          case when reference_id='wrong' then 'USD' else 'CAD' end
        from public.orders where reference_id in ('matched','wrong');
      -- Multiple failures for one open intent, an expired observation, a
      -- different intent, and a resolved checkout must count as one.
      insert into public.payments(order_id,store_id,provider,provider_payment_id,method,status,amount,currency,created_at)
        select id,store_id,'stripe',v.intent,'STRIPE','FAILED',250,'CAD',now()-v.age::interval
        from public.orders join (values
          ('webhook','webhook','1 hour'),('webhook','webhook','1 minute'),
          ('stale','attached','61 minutes'),('stale','other','1 minute'),
          ('matched','matched','1 minute')
        ) v(ref,intent,age) on orders.reference_id=v.ref;
      insert into public.stale_payment_cancellations select id from public.orders where reference_id='stale';
      update public.order_email_outbox e set
        dispatch_attempts=case when o.reference_id in ('fresh','stale','matched','wrong','cash') then 3 else 0 end,
        next_delivery=case o.reference_id when 'review' then 'infinity'::timestamptz
          when 'fresh' then now()+interval '1 minute' else now()-interval '2 minutes' end
      from public.orders o where e.order_id=o.id;
      insert into public.order_email_outbox(order_id,previous_status,new_status,next_delivery)
        select id,'PLACED','CONFIRMED',now()-interval '1 hour' from public.orders where reference_id='review';
      insert into public.notification_deliveries(channel,idempotency_key,status,claimed_at,email_attempts,email_suspended,last_error)
        select 'email.order-status-update','order-event-'||e.event_id,
          case o.reference_id when 'matched' then 'sent' when 'declined' then 'failed' else 'pending' end,
          now()-case when o.reference_id='stale' then interval '299 seconds' else interval '5 minutes' end,
          3,o.reference_id='declined','private fixture'
        from public.order_email_outbox e join public.orders o on o.id=e.order_id
        where o.reference_id in ('matched','wrong','declined','stale');
      insert into public.notification_deliveries(channel,idempotency_key,status)
        values ('email.order-confirmation','separate','failed'),('other','background','failed');
      set local role service_role;
    `);
    const expected = {
      setup_unresolved: 1,
      payment_review: 1,
      payment_stale: 1,
      payment_failed: 2,
      cancellation_claims: 1,
      paid_without_receipt: 2,
      delivery_active: 1,
      delivery_failed: 2,
      delivery_expired: 1,
      delivery_exhausted: 2,
      delivery_suspended: 1,
      outbox_pending: 11,
      outbox_parked: 1,
      outbox_sequenced: 1,
      dispatch_exhausted: 2,
      dispatch_overdue: 4,
    };
    assert.deepEqual(await report(), expected);
    await db.exec('commit; set role service_role; begin read only');
    const before = await report();
    assert.deepEqual(await report(), before);
    await db.exec('commit');
  } finally {
    await db.close();
  }
});
