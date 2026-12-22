-- A different device can generate a different attempt UUID for the same purchase.
-- Serialize identical open purchases without requiring historical duplicates to be rewritten.
create function public.guard_duplicate_checkout() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(
    new.user_id::text || new.store_id::text || (new.metadata->>'fingerprint'), 1));
  if exists (
    select from public.orders o
    where o.user_id = new.user_id and o.store_id = new.store_id and o.id <> new.id
      and o.metadata->>'paymentSetup' = 'started'
      and o.metadata->>'fingerprint' = new.metadata->>'fingerprint'
      and o.payment->>'status' is distinct from 'PAID'
      and not (o.status = 'CANCELLED' and o.payment->>'status' is not distinct from 'CANCELLED')
  ) then
    raise exception 'Existing checkout requires review' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_duplicate_checkout() from public, anon, authenticated;
create trigger orders_guard_duplicate_checkout before insert on public.orders
  for each row when (new.metadata->>'paymentSetup' = 'started' and new.metadata->>'fingerprint' is not null)
  execute function public.guard_duplicate_checkout();

-- One short-lived approval per order. A definitive client-side decline may
-- exchange its private, single-use approval ID for a new one. A lost response
-- never authorizes a retry by itself. Each request must recheck the provider.
create table public.checkout_approvals (
  order_id uuid primary key references public.orders(id) on delete cascade,
  approval_id uuid not null,
  expires_at timestamptz not null
);
alter table public.checkout_approvals enable row level security;
revoke all on public.checkout_approvals from public, anon, authenticated;
grant select, insert, update on public.checkout_approvals to service_role;

create function public.check_checkout_payment(
  p_order_id uuid, p_user_id uuid, p_store_id uuid, p_intent text,
  p_fingerprint text, p_amount bigint, p_currency text,
  p_approval_id uuid, p_previous_approval uuid
) returns text language plpgsql set search_path = pg_catalog as $$
begin
  perform from public.orders o where o.id = p_order_id and o.user_id = p_user_id
    and o.store_id = p_store_id and o.status = 'PLACED'
    and o.metadata->>'paymentSetup' = 'started' and o.metadata->>'fingerprint' = p_fingerprint
    and o.payment->>'method' = 'STRIPE' and o.payment->>'status' = 'PENDING'
    and o.payment->>'provider' = 'stripe' and o.payment->>'providerPaymentId' = p_intent
    and o.total_amount = p_amount and o.total_currency = p_currency
    and o.created_at > clock_timestamp() - interval '72 hours'
    for update;
  if not found
    or exists (select from public.stale_payment_cancellations where order_id = p_order_id)
    or not public.has_verified_inventory_reservation(p_order_id)
  then return 'review'; end if;

  -- Reconciliation records one row per intent/status, even across repeated attempts.
  -- The locked order must be pending now. A past processing observation is safe
  -- only alongside a verified return to requires_payment_method for this intent.
  if not exists (
    select from public.payments where order_id = p_order_id
    having count(*) filter (where status = 'INITIATED') = 1
      and (count(*) filter (where status = 'PROCESSING') = 0
        or count(*) filter (where status = 'PENDING') = 1)
      -- IS TRUE prevents bool_and from skipping a row with missing evidence.
      and bool_and((
        store_id = p_store_id and provider = 'stripe' and provider_payment_id = p_intent
        and method = 'STRIPE' and amount = p_amount and currency = p_currency
        and (status in ('INITIATED', 'FAILED') or (
          metadata->>'source' = 'payment-reconciliation'
          and provider_event_id = 'reconciliation:' || p_intent || ':' || status::text
          and case status
            when 'PENDING' then metadata->>'rawStatus' = 'requires_payment_method'
            when 'PROCESSING' then metadata->>'rawStatus' in
              ('processing', 'requires_action', 'requires_capture', 'requires_confirmation')
            else false
          end
        ))
      ) is true)
  ) then return 'review'; end if;

  if exists (select from public.checkout_approvals where order_id = p_order_id
      and expires_at > clock_timestamp()
      and (p_approval_id is null or approval_id is distinct from p_previous_approval))
  then return 'busy'; end if;
  if p_approval_id is not null then
    insert into public.checkout_approvals(order_id, approval_id, expires_at)
      values (p_order_id, p_approval_id, clock_timestamp() + interval '2 minutes')
      on conflict (order_id) do update set approval_id = excluded.approval_id,
        expires_at = excluded.expires_at;
  end if;
  return 'ready';
end;
$$;
revoke all on function public.check_checkout_payment(uuid,uuid,uuid,text,text,bigint,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.check_checkout_payment(uuid,uuid,uuid,text,text,bigint,text,uuid,uuid) to service_role;

create function public.backend_ready_20261220() returns boolean
language sql stable security invoker set search_path = pg_catalog as $$
  select public.backend_ready_20261213()
    and exists (select from pg_trigger where tgrelid='public.orders'::regclass
      and tgname='orders_guard_duplicate_checkout' and tgenabled in ('O','A'))
    and has_table_privilege(current_user,'public.checkout_approvals','SELECT')
    and has_table_privilege(current_user,'public.checkout_approvals','INSERT')
    and has_table_privilege(current_user,'public.checkout_approvals','UPDATE')
    and has_function_privilege(current_user,to_regprocedure(
      'public.check_checkout_payment(uuid,uuid,uuid,text,text,bigint,text,uuid,uuid)'),'EXECUTE');
$$;
revoke all on function public.backend_ready_20261220() from public,anon,authenticated;
grant execute on function public.backend_ready_20261220() to service_role;
