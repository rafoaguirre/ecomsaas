-- Only the API may invoke these steps. The buyer supplies the reviewed purchase,
-- never the authenticated identity, the phase or the result of a provider call.
create function public.buyer_checkout_cancellation(
  p_order_id uuid, p_user_id uuid, p_store_id uuid, p_intent text,
  p_fingerprint text, p_amount bigint, p_currency text, p_step text
) returns text language plpgsql security invoker set search_path = pg_catalog as $$
declare
  o public.orders%rowtype;
  payment_state text;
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

  payment_state := o.payment->>'status';
  if o.status = 'CANCELLED' and payment_state = 'CANCELLED' then return 'cancelled'; end if;
  if payment_state = 'PAID' then return 'verify'; end if;
  if o.status <> 'PLACED' or (payment_state in ('PENDING','CANCELLED')) is not true
    or not public.has_verified_inventory_reservation(p_order_id)
  then return 'review'; end if;

  -- A worker may already have recorded the provider cancellation after a lost
  -- response. Only accept that observation for this exact intent. A receipt,
  -- missing attachment or unresolved processing observation requires review.
  if not exists (
    select from public.payments where order_id = p_order_id
    having count(*) filter (where status = 'INITIATED') = 1
      and count(*) filter (where status = 'CANCELLED') = (payment_state = 'CANCELLED')::int
      and (count(*) filter (where status = 'PROCESSING') = 0
        or count(*) filter (where status in ('PENDING','CANCELLED')) >= 1)
      and bool_and((
        store_id = p_store_id and provider = 'stripe' and provider_payment_id = p_intent
        and method = 'STRIPE' and amount = p_amount and currency = p_currency
        and (status in ('INITIATED','FAILED') or (
          metadata->>'source' = 'payment-reconciliation'
          and provider_event_id = 'reconciliation:' || p_intent || ':' || status::text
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
  if p_step = 'claim' then
    -- The payment and intent-attachment RPCs check this same durable claim.
    insert into public.stale_payment_cancellations(order_id) values(o.id) on conflict do nothing;
  end if;
  if p_step <> 'finish' then
    return case when payment_state = 'CANCELLED' then 'recorded' else 'ready' end;
  end if;

  if not exists (select from public.stale_payment_cancellations where order_id = o.id)
    then return 'review'; end if;
  -- The provider has confirmed cancellation. The locked status change, recorded
  -- stock debits and ledger entry commit together, including on a retried finish.
  perform public.cancel_stale_order_safely_v2(o.id, 'PLACED', payment_state, p_intent);
  if payment_state <> 'CANCELLED' then
    insert into public.payments(order_id, store_id, provider, provider_payment_id,
      provider_event_id, method, status, amount, currency, metadata)
    values(o.id, o.store_id, 'stripe', p_intent, 'buyer-cancel:' || p_intent,
      'STRIPE', 'CANCELLED', o.total_amount, o.total_currency,
      '{"source":"buyer-cancellation","rawStatus":"canceled"}');
  end if;
  return 'cancelled';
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
  if not found then return false; end if;
  if o.metadata->>'paymentSetup' = 'started' then
    -- Expiry must not bypass the original checkout's ledger or approval checks.
    return public.buyer_checkout_cancellation(o.id, o.user_id, o.store_id,
      p_provider_payment_id, o.metadata->>'fingerprint', o.total_amount, o.total_currency, 'claim')
      in ('ready', 'recorded');
  end if;
  if not public.has_verified_inventory_reservation(p_order_id)
    or exists (select from public.checkout_approvals where order_id = p_order_id and expires_at > clock_timestamp())
  then return false; end if;
  insert into public.stale_payment_cancellations(order_id) values (p_order_id) on conflict do nothing;
  return true;
end;
$$;

create function public.backend_ready_20261223() returns boolean
language sql stable security invoker set search_path = pg_catalog as $$
  select public.backend_ready_20261220()
    and has_function_privilege(current_user,to_regprocedure(
      'public.buyer_checkout_cancellation(uuid,uuid,uuid,text,text,bigint,text,text)'),'EXECUTE');
$$;
revoke all on function public.backend_ready_20261223() from public,anon,authenticated;
grant execute on function public.backend_ready_20261223() to service_role;
