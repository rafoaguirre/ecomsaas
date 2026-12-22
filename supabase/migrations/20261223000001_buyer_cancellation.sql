-- Inspect the locked order using the same evidence at claim and finalization.
-- This helper cannot change the order or contact the payment provider.
create function public.checkout_cancellation_state(o public.orders) returns text
language plpgsql security invoker set search_path = pg_catalog as $$
declare
  intent text := o.payment->>'providerPaymentId';
  payment_state text;
begin
  payment_state := o.payment->>'status';
  if o.status = 'CANCELLED' and payment_state = 'CANCELLED' then return 'cancelled'; end if;
  if payment_state = 'PAID' then return 'verify'; end if;
  if (o.metadata->>'paymentSetup' = 'started'
      and nullif(o.metadata->>'fingerprint','') is not null
      and o.payment->>'provider' = 'stripe' and o.payment->>'method' = 'STRIPE'
      and nullif(intent,'') is not null) is not true
    or o.status <> 'PLACED' or (payment_state in ('PENDING','CANCELLED')) is not true
    or not public.has_verified_inventory_reservation(o.id)
  then return 'review'; end if;

  -- A worker may already have recorded the provider cancellation after a lost
  -- response. Only accept that observation for this exact intent. A receipt,
  -- missing attachment or unresolved processing observation requires review.
  if not exists (
    select from public.payments where order_id = o.id
    having count(*) filter (where status = 'INITIATED') = 1
      and count(*) filter (where status = 'CANCELLED') = (payment_state = 'CANCELLED')::int
      and (count(*) filter (where status = 'PROCESSING') = 0
        or count(*) filter (where status in ('PENDING','CANCELLED')) >= 1)
      and bool_and((
        store_id = o.store_id and provider = 'stripe' and provider_payment_id = intent
        and method = 'STRIPE' and amount = o.total_amount and currency = o.total_currency
        and (status in ('INITIATED','FAILED') or (
          metadata->>'source' = 'payment-reconciliation'
          and provider_event_id = 'reconciliation:' || intent || ':' || status::text
          and case status
            when 'PENDING' then metadata->>'rawStatus' = 'requires_payment_method'
            when 'PROCESSING' then metadata->>'rawStatus' in
              ('processing','requires_action','requires_capture','requires_confirmation')
            when 'CANCELLED' then metadata->>'rawStatus' = 'canceled'
            else false
          end
        ))
      ) is true)
  ) then return 'review'; end if;
  if exists (select from public.checkout_approvals where order_id = o.id
      and expires_at > clock_timestamp()) then return 'busy'; end if;
  return case when payment_state = 'CANCELLED' then 'recorded' else 'ready' end;
end;
$$;
revoke all on function public.checkout_cancellation_state(public.orders) from public,anon,authenticated;
grant execute on function public.checkout_cancellation_state(public.orders) to service_role;

-- Keep the existing RPC signature and stock algorithm for older images. Both
-- worker and buyer now commit the ledger, order and inventory in this transaction.
create or replace function public.cancel_stale_order_safely_v2(
  p_order_id uuid,
  p_expected_status text,
  p_expected_payment_status text,
  p_expected_provider_payment_id text
) returns bigint
language plpgsql
security invoker set search_path = pg_catalog
as $$
declare
  current_order public.orders%rowtype;
  reservation record;
  units_released bigint := 0;
begin
  select * into current_order from public.orders where id = p_order_id for update;
  if not found
     or current_order.status::text <> 'PLACED'
     or current_order.status::text is distinct from p_expected_status
     or current_order.payment->>'status' is distinct from p_expected_payment_status
     or current_order.payment->>'providerPaymentId' is distinct from p_expected_provider_payment_id
     or current_order.payment->>'status' not in ('PENDING', 'INITIATED', 'PROCESSING', 'FAILED', 'CANCELLED') then
    raise exception 'Stale cancellation concurrency conflict' using errcode = '40001';
  end if;
  if p_expected_provider_payment_id is null and (
    current_order.payment->>'status' = 'PROCESSING'
    or current_order.metadata->>'paymentSetup' = 'started'
    or not exists (select 1 from public.orders_without_payment_setup where order_id = p_order_id)
  ) then
    raise exception 'Unresolved payment setup requires manual review' using errcode = '40001';
  end if;
  -- Missing checkout metadata on an attached Stripe intent must never select
  -- the direct-placement path. Only orders without an intent can use that path.
  if p_expected_provider_payment_id is not null then
    -- A claim survives a lost provider reply. Re-read the evidence at commit,
    -- even when scheduled cleanup won the race to finalize a buyer's claim.
    if not exists (select from public.stale_payment_cancellations where order_id = p_order_id)
       or public.checkout_cancellation_state(current_order) not in ('ready','recorded') then
      raise exception 'Checkout cancellation conflict' using errcode = '40001';
    end if;
    if p_expected_payment_status <> 'CANCELLED' then
      insert into public.payments(order_id, store_id, provider, provider_payment_id,
        provider_event_id, method, status, amount, currency, metadata)
      values(current_order.id, current_order.store_id, 'stripe', p_expected_provider_payment_id,
        'checkout-cancel:' || p_expected_provider_payment_id, 'STRIPE', 'CANCELLED',
        current_order.total_amount, current_order.total_currency,
        '{"source":"checkout-cancellation","rawStatus":"canceled"}');
    end if;
  elsif not public.has_verified_inventory_reservation(p_order_id) then
    raise exception 'Unverified inventory reservation requires manual review' using errcode = '40001';
  end if;

  delete from public.stale_payment_cancellations where order_id = p_order_id;
  update public.orders set
    status = 'CANCELLED',
    payment = current_order.payment || jsonb_build_object('status', 'CANCELLED'),
    updated_at = now()
  where id = current_order.id;

  -- The locked PLACED -> CANCELLED transition fences replay. Restore only
  -- recorded debits, even if the vendor disabled tracking in the meantime.
  for reservation in
    select product_id, reserved_quantity from public.order_inventory_reservations
    where order_id = p_order_id and reserved_quantity > 0 order by product_id
  loop
    update public.products set inventory = jsonb_set(inventory, '{quantity}',
      to_jsonb((inventory->>'quantity')::integer + reservation.reserved_quantity))
    where id = reservation.product_id and inventory->>'quantity' is not null;
    if not found then
      raise exception 'No inventory quantity for reserved product %', reservation.product_id;
    end if;
    units_released := units_released + reservation.reserved_quantity;
  end loop;
  return units_released;
end;
$$;
revoke all on function public.cancel_stale_order_safely_v2(uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.cancel_stale_order_safely_v2(uuid,text,text,text) to service_role;

-- Only trusted services may invoke these steps. The buyer supplies the reviewed purchase,
-- never the authenticated identity, the phase or the result of a provider call.
create function public.buyer_checkout_cancellation(
  p_order_id uuid, p_user_id uuid, p_store_id uuid, p_intent text,
  p_fingerprint text, p_amount bigint, p_currency text, p_step text
) returns text language plpgsql security invoker set search_path = pg_catalog as $$
declare
  o public.orders%rowtype;
  evidence text;
begin
  select * into o from public.orders
    where id = p_order_id and user_id = p_user_id and store_id = p_store_id for update;
  if not found then return 'missing'; end if;
  if (p_step in ('inspect','claim','finish')
    and o.metadata->>'paymentSetup' = 'started'
    and o.metadata->>'fingerprint' = p_fingerprint
    and o.payment->>'provider' = 'stripe' and o.payment->>'method' = 'STRIPE'
    and o.payment->>'providerPaymentId' = p_intent and p_intent <> ''
    and o.total_amount = p_amount and o.total_currency = p_currency) is not true
  then return 'review'; end if;

  evidence := public.checkout_cancellation_state(o);
  if evidence not in ('ready','recorded') then return evidence; end if;
  if p_step = 'claim' then
    insert into public.stale_payment_cancellations(order_id) values(o.id) on conflict do nothing;
  elsif p_step = 'finish' then
    if not exists (select from public.stale_payment_cancellations where order_id = o.id)
      then return 'review'; end if;
    perform public.cancel_stale_order_safely_v2(o.id, 'PLACED', o.payment->>'status', p_intent);
    return 'cancelled';
  end if;
  return evidence;
end;
$$;
revoke all on function public.buyer_checkout_cancellation(uuid,uuid,uuid,text,text,bigint,text,text)
  from public, anon, authenticated;
grant execute on function public.buyer_checkout_cancellation(uuid,uuid,uuid,text,text,bigint,text,text)
  to service_role;

-- A payment approval may cross the stale-order deadline. Serialize scheduled
-- cleanup on the same order lock and respect that approval too.
create or replace function public.claim_stale_payment_cancellation(
  p_order_id uuid, p_payment_status text, p_provider_payment_id text
) returns boolean language plpgsql set search_path = pg_catalog as $$
declare
  o public.orders%rowtype;
begin
  select * into o from public.orders where id = p_order_id and status = 'PLACED'
    and payment->>'status' = p_payment_status and p_payment_status in ('PENDING','INITIATED','FAILED','PROCESSING','CANCELLED')
    and payment->>'provider' = 'stripe' and payment->>'providerPaymentId' = p_provider_payment_id for update;
  if not found or public.checkout_cancellation_state(o) not in ('ready','recorded')
    then return false; end if;
  insert into public.stale_payment_cancellations(order_id) values (p_order_id) on conflict do nothing;
  return true;
end;
$$;

-- A success webhook can recover a checkout whose original attach timed out.
-- Serialize the first ledger write across different order locks so the same
-- Stripe intent cannot also be claimed by another order or store. Further
-- observations for the same order are expected and remain idempotent.
create function public.guard_stripe_intent_owner() returns trigger
language plpgsql security invoker set search_path = pg_catalog as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.provider_payment_id, 2));
  if exists (
    select from public.payments p
    where p.provider = 'stripe' and p.provider_payment_id = new.provider_payment_id
      and (p.order_id <> new.order_id or p.store_id <> new.store_id)
  ) then
    raise exception 'Payment intent ownership conflict' using errcode = '40001';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_stripe_intent_owner() from public,anon,authenticated;
create trigger payments_guard_stripe_intent_owner
  before insert or update of provider, provider_payment_id, order_id, store_id on public.payments
  for each row when (new.provider = 'stripe' and new.provider_payment_id is not null)
  execute function public.guard_stripe_intent_owner();

-- A provider response for an unknown or different order is not a receipt.
-- Record a review event against the original order, never a foreign identifier
-- or amount. Match the version read by the job so a racing payment always wins.
create function public.hold_unverified_checkout_payment(
  p_order_id uuid, p_expected_status text, p_expected_payment_status text,
  p_provider_payment_id text
) returns boolean language plpgsql security invoker set search_path = pg_catalog as $$
declare
  o public.orders%rowtype;
begin
  select * into o from public.orders where id = p_order_id
    and status::text = p_expected_status
    and status::text in ('PLACED','CONFIRMED','PROCESSING','PACKED','IN_TRANSIT','DELIVERED','COMPLETED')
    and payment->>'method' = 'STRIPE' and payment->>'provider' = 'stripe'
    and payment->>'status' = p_expected_payment_status
    and p_expected_payment_status in ('PENDING','INITIATED','PROCESSING','FAILED')
    and payment->>'providerPaymentId' = nullif(p_provider_payment_id,'') for update;
  if not found then return false; end if;

  insert into public.payments(order_id, store_id, provider, provider_payment_id,
    provider_event_id, method, status, amount, currency, metadata)
  values(o.id, o.store_id, 'stripe', p_provider_payment_id,
    'unverified:' || o.id || ':' || p_provider_payment_id,
    'STRIPE', 'REVIEW_REQUIRED', o.total_amount, o.total_currency,
    '{"source":"payment-reconciliation","reason":"unverified-provider-evidence","amountSource":"order-total"}');
  update public.orders set payment = payment || '{"status":"REVIEW_REQUIRED"}'::jsonb,
    updated_at = now() where id = o.id;
  return true;
end;
$$;
revoke all on function public.hold_unverified_checkout_payment(uuid,text,text,text)
  from public,anon,authenticated;
grant execute on function public.hold_unverified_checkout_payment(uuid,text,text,text) to service_role;

create function public.backend_ready_20261223() returns boolean
language sql stable security invoker set search_path = pg_catalog as $$
  select public.backend_ready_20261220()
    and exists (select from pg_trigger where tgrelid='public.payments'::regclass
      and tgname='payments_guard_stripe_intent_owner' and tgenabled in ('O','A'))
    and has_function_privilege(current_user,to_regprocedure(
      'public.hold_unverified_checkout_payment(uuid,text,text,text)'),'EXECUTE')
    and has_function_privilege(current_user,to_regprocedure(
      'public.checkout_cancellation_state(public.orders)'),'EXECUTE')
    and has_function_privilege(current_user,to_regprocedure(
      'public.buyer_checkout_cancellation(uuid,uuid,uuid,text,text,bigint,text,text)'),'EXECUTE');
$$;
revoke all on function public.backend_ready_20261223() from public,anon,authenticated;
grant execute on function public.backend_ready_20261223() to service_role;
