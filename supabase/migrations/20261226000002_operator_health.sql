-- A single read snapshot for the private operator command. Keep checkout,
-- worker startup and the public health endpoint independent of this function.
create function public.operator_health_v1() returns jsonb
language sql stable security invoker set search_path = pg_catalog as $$
  with checkout as (
    select o.id, o.store_id, o.created_at, o.status, o.total_amount, o.total_currency,
           o.payment->>'status' as state,
           case when btrim(o.payment->>'providerPaymentId') <> '' then o.payment->>'providerPaymentId' end as intent,
           o.payment->>'provider' as provider,
           o.payment->>'method' as method
    from public.orders o
    where o.payment->>'method' = 'STRIPE' or o.payment->>'provider' = 'stripe'
       or o.payment->>'status' = 'REVIEW_REQUIRED'
  ), payment_counts as (
    select jsonb_build_object(
      -- Include interrupted setup even after the "not started" marker was
      -- consumed. Missing evidence never authorizes cancellation or replay.
      'setup_unresolved', count(*) filter (
        where status = 'PLACED' and intent is null
          and state in ('PENDING','INITIATED','PROCESSING','FAILED','CANCELLED')
          and created_at <= now() - interval '5 minutes'),
      'payment_review', count(*) filter (where state = 'REVIEW_REQUIRED'),
      -- A decline webhook can record a ledger row without changing the order
      -- summary. Count the open order once, even after multiple declines.
      'payment_failed', count(*) filter (
        where status = 'PLACED' and (state = 'FAILED' or (
          state in ('PENDING','INITIATED','PROCESSING') and exists (
            select 1 from public.payments p
            where p.order_id = o.id and p.store_id = o.store_id
              and p.provider = 'stripe' and p.provider_payment_id = o.intent
              and p.status = 'FAILED' and p.created_at >= now() - interval '1 hour'
          )))),

      'payment_stale', count(*) filter (
        where status = 'PLACED' and intent is not null
          and state in ('PENDING','INITIATED','PROCESSING','FAILED','CANCELLED')
          and created_at <= now() - interval '72 hours'),
      'cancellation_claims', (select count(*) from public.stale_payment_cancellations),
      'paid_without_receipt', count(*) filter (
        where state = 'PAID' and (
          intent is null or provider is distinct from 'stripe' or method is distinct from 'STRIPE'
          or not exists (
            select 1 from public.payments p
            where p.order_id = o.id and p.store_id = o.store_id
              and p.provider = 'stripe' and p.method = 'STRIPE'
              and p.provider_payment_id = o.intent and p.status = 'PAID'
              and p.amount = o.total_amount and p.currency = o.total_currency
          )))
    ) as counts from checkout o
  ), deliveries as (
    select status, email_suspended, email_attempts,
           status = 'pending' and claimed_at > now() - interval '5 minutes' as leased
    from public.notification_deliveries
    where channel in ('email.order-confirmation','email.order-status-update')
      and status <> 'sent'
  ), delivery_counts as (
    select jsonb_build_object(
      'delivery_active', count(*) filter (where leased),
      'delivery_expired', count(*) filter (where status = 'pending' and not leased),
      'delivery_failed', count(*) filter (where status = 'failed'),
      'delivery_suspended', count(*) filter (where email_suspended),
      'delivery_exhausted', count(*) filter (where email_attempts >= 3 and not leased)
    ) as counts from deliveries
  ), events as (
    -- The next sweep removes sent receipts before deciding which event is due.
    select e.event_id, e.dispatch_attempts, e.next_delivery,
           min(e.event_id) over (partition by e.order_id) as first_event,
           coalesce(d.status = 'pending' and d.claimed_at > now() - interval '5 minutes', false) as leased,
           coalesce(d.email_suspended, false) or coalesce(d.email_attempts, 0) >= 3 as held
    from public.order_email_outbox e
    left join public.notification_deliveries d on d.channel = 'email.order-status-update'
      and d.idempotency_key = 'order-event-' || e.event_id
    where d.status is distinct from 'sent'
  ), relay_counts as (
    select jsonb_build_object(
      'outbox_pending', count(*),
      'outbox_parked', count(*) filter (where e.next_delivery = 'infinity'),
      'outbox_sequenced', count(*) filter (where e.event_id <> e.first_event),
      'dispatch_exhausted', count(*) filter (
        where e.dispatch_attempts >= 3 and e.next_delivery <= now()
          and not leased),
      'dispatch_overdue', count(*) filter (
        where e.event_id = e.first_event and e.next_delivery <= now() - interval '2 minutes'
          and e.dispatch_attempts < 3 and not leased
          and not held)
    ) as counts
    from events e
  )
  select p.counts || d.counts || r.counts
  from payment_counts p cross join delivery_counts d cross join relay_counts r;
$$;

revoke all on function public.operator_health_v1() from public, anon, authenticated;
grant execute on function public.operator_health_v1() to service_role;
