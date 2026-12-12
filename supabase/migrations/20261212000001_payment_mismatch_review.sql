-- A successful provider operation is not necessarily a fully paid order.
-- Receipts in another currency, short payments and overpayments all require review.
alter type public.payment_status add value if not exists 'REVIEW_REQUIRED';

-- Repair summaries written by earlier reconciliation code. Preserve historical
-- provider observations, including their original event IDs, for audit.
update public.orders o
set payment = jsonb_set(o.payment, '{status}', '"REVIEW_REQUIRED"')
where o.payment->>'status' = 'PAID'
  and o.payment->>'provider' = 'stripe'
  and exists (
    select 1 from public.payments p
    where p.order_id = o.id and p.provider = 'stripe'
      and p.provider_payment_id = o.payment->>'providerPaymentId'
      and p.status = 'PAID' and (p.amount <> o.total_amount or p.currency <> o.total_currency)
  )
  and not exists (
    select 1 from public.payments p
    where p.order_id = o.id and p.provider = 'stripe'
      and p.provider_payment_id = o.payment->>'providerPaymentId'
      and p.status = 'PAID' and p.amount = o.total_amount and p.currency = o.total_currency
  );

-- Cover direct vendor updates, service-role aggregate saves, and stale concurrent
-- writes. Only a matching receipt committed under the same lock may lift a hold.
create function public.guard_order_payment_review()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if old.payment->>'status' = 'REVIEW_REQUIRED'
     and (new.status is distinct from old.status
          or new.fulfillment is distinct from old.fulfillment
          or new.payment is distinct from old.payment
          or new.total_amount is distinct from old.total_amount
          or new.total_currency is distinct from old.total_currency) then
    if current_setting('role', true) in ('anon', 'authenticated')
       or new.fulfillment is distinct from old.fulfillment
       or new.payment->>'status' is distinct from 'PAID'
       or new.payment->>'provider' is distinct from old.payment->>'provider'
       or new.payment->>'providerPaymentId' is distinct from old.payment->>'providerPaymentId'
       or new.total_amount is distinct from old.total_amount
       or new.total_currency is distinct from old.total_currency
       or not (new.status = old.status or (old.status = 'PLACED' and new.status = 'CONFIRMED'))
       or not exists (
         select 1 from public.payments p
         where p.order_id = old.id and p.store_id = old.store_id
           and p.provider = old.payment->>'provider'
           and p.provider_payment_id = old.payment->>'providerPaymentId'
           and p.status = 'PAID' and p.amount = old.total_amount and p.currency = old.total_currency
       ) then
      raise exception 'Payment review required' using errcode = '40001';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.guard_order_payment_review() from public, anon, authenticated;
create trigger orders_guard_payment_review before update on public.orders
for each row execute function public.guard_order_payment_review();

create or replace function public.reconcile_payment_outcome(
  p_order_id uuid,
  p_expected_status text,
  p_expected_payment_status text,
  p_provider_payment_id text,
  p_next_status text,
  p_payment jsonb,
  p_notes jsonb default '[]'::jsonb
) returns void
language plpgsql
set search_path = public
as $$
declare
  current_order public.orders%rowtype;
  receipt_status text := p_payment->>'status';
  receipt_amount bigint := (p_payment->>'amount')::bigint;
  receipt_currency text := p_payment->>'currency';
  intent_id text := p_payment->>'provider_payment_id';
  event_id text := p_payment->>'provider_event_id';
begin
  select * into current_order from public.orders where id = p_order_id for update;
  if not found
     or current_order.status::text is distinct from p_expected_status
     or current_order.payment->>'status' is distinct from p_expected_payment_status
     or current_order.payment->>'providerPaymentId' is distinct from p_provider_payment_id then
    raise exception 'Payment reconciliation concurrency conflict' using errcode = '40001';
  end if;

  if nullif(intent_id, '') is null or nullif(event_id, '') is null
     or p_payment->>'order_id' is distinct from p_order_id::text
     or p_payment->>'store_id' is distinct from current_order.store_id::text
     or p_payment->>'method' is distinct from current_order.payment->>'method'
     or nullif(p_payment->>'provider', '') is null
     or receipt_amount is null or receipt_amount < 0 or nullif(receipt_currency, '') is null
     or p_next_status is null
     or not (p_next_status = p_expected_status or
       (p_expected_status = 'PLACED' and p_next_status = 'CONFIRMED')) then
    raise exception 'Invalid payment reconciliation outcome' using errcode = '22023';
  end if;

  if p_provider_payment_id is null then
    -- A verified success webhook can arrive after Stripe created an intent
    -- but the API timed out before attaching it. Never attach a direct order.
    if current_order.payment->>'provider' is not null
       or current_order.payment->>'method' is distinct from 'STRIPE'
       or current_order.metadata->>'paymentSetup' is distinct from 'started'
       or p_payment->>'provider' is distinct from 'stripe'
       or p_payment->'metadata'->>'source' is distinct from 'payment-webhook'
       or receipt_status not in ('PAID','REVIEW_REQUIRED')
       or exists (select 1 from public.orders_without_payment_setup where order_id = p_order_id) then
      raise exception 'Unknown payment intent' using errcode = '22023';
    end if;
  elsif intent_id is distinct from p_provider_payment_id
     or p_payment->>'provider' is distinct from current_order.payment->>'provider' then
    raise exception 'Payment intent does not match order' using errcode = '22023';
  end if;

  -- Also protect older callers that still submit PAID on a mismatch.
  if receipt_status in ('PAID', 'REVIEW_REQUIRED') then
    if receipt_amount <> current_order.total_amount or receipt_currency <> current_order.total_currency then
      receipt_status := 'REVIEW_REQUIRED';
      if event_id = 'reconciliation:' || intent_id || ':PAID' then
        event_id := 'reconciliation:' || intent_id || ':REVIEW_REQUIRED:' || receipt_amount || ':' || receipt_currency;
      end if;
    elsif receipt_status = 'REVIEW_REQUIRED' then
      raise exception 'Inconsistent review state for matching payment' using errcode = '22023';
    end if;
  elsif p_expected_payment_status in ('PAID', 'REVIEW_REQUIRED') then
    raise exception 'Cannot replace a receipt with an in-flight observation' using errcode = '40001';
  end if;
  if p_next_status <> p_expected_status and receipt_status is distinct from 'PAID' then
    raise exception 'Payment does not match order total' using errcode = '22023';
  end if;

  insert into public.payments (
    id, order_id, store_id, provider, provider_payment_id, provider_event_id,
    method, status, amount, currency, metadata
  ) values (
    (p_payment->>'id')::uuid, current_order.id, current_order.store_id,
    p_payment->>'provider', intent_id, event_id,
    (p_payment->>'method')::public.payment_method, receipt_status::public.payment_status,
    receipt_amount, receipt_currency, coalesce(p_payment->'metadata', '{}'::jsonb)
  ) on conflict (provider, provider_event_id) where provider_event_id is not null do nothing;
  if not found then
    if not exists (
      select 1 from public.payments p
      where p.provider = p_payment->>'provider' and p.provider_event_id = event_id
        and p.order_id = current_order.id and p.store_id = current_order.store_id
        and p.provider_payment_id = intent_id and p.status::text = receipt_status
        and p.amount = receipt_amount and p.currency = receipt_currency
    ) then
      raise exception 'Payment event conflicts with existing receipt' using errcode = '22023';
    end if;
    -- A retry of the original short receipt after a matching receipt must not
    -- reopen a review that was already resolved.
    if (receipt_status = 'REVIEW_REQUIRED' and p_expected_payment_status = 'PAID')
       or (p_expected_payment_status = receipt_status and p_expected_status = p_next_status) then
      return;
    end if;
  end if;

  update public.orders set
    status = p_next_status::public.order_status,
    payment = current_order.payment || jsonb_build_object(
      'status', receipt_status, 'provider', p_payment->>'provider', 'providerPaymentId', intent_id
    ),
    notes = coalesce(current_order.notes, '[]'::jsonb) || coalesce(p_notes, '[]'::jsonb),
    updated_at = now()
  where id = current_order.id;
end;
$$;
revoke execute on function public.reconcile_payment_outcome(uuid,text,text,text,text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.reconcile_payment_outcome(uuid,text,text,text,text,jsonb,jsonb) to service_role;

create or replace function public.find_orders_needing_payment_reconciliation(
  p_limit integer default 100,
  p_after_created_at timestamptz default null,
  p_after_id uuid default null
)
returns setof jsonb
language sql stable
set search_path = public
as $$
  select to_jsonb(o) || jsonb_build_object('order_items',
    coalesce((select jsonb_agg(to_jsonb(i)) from public.order_items i where i.order_id = o.id), '[]'::jsonb))
  from public.orders o
  where o.status::text in ('PLACED', 'CONFIRMED', 'PROCESSING', 'PACKED', 'IN_TRANSIT', 'DELIVERED', 'COMPLETED')
    and o.payment->>'provider' = 'stripe'
    and nullif(o.payment->>'providerPaymentId', '') is not null
    and (p_after_created_at is null or
      (date_trunc('milliseconds', o.created_at), o.id) > (p_after_created_at, p_after_id))
    and (
      o.payment->>'status' in ('PENDING', 'INITIATED', 'PROCESSING', 'FAILED', 'REVIEW_REQUIRED')
      or (o.payment->>'status' = 'PAID' and not exists (
        select 1 from public.payments p
        where p.order_id = o.id and p.provider = 'stripe'
          and p.provider_payment_id = o.payment->>'providerPaymentId' and p.status::text = 'PAID'
          and p.amount = o.total_amount and p.currency = o.total_currency
      ))
    )
  order by date_trunc('milliseconds', o.created_at), o.id
  limit greatest(1, least(coalesce(p_limit, 100), 500));
$$;

revoke execute on function public.find_orders_needing_payment_reconciliation(integer, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.find_orders_needing_payment_reconciliation(integer, timestamptz, uuid) to service_role;
