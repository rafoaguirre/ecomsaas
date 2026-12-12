-- A versioned, read-only check for the service role. A successful HTTP startup
-- must imply the order, recovery and notification contracts exist on this DB.
create function public.backend_ready_20261212()
returns boolean
language sql stable security invoker
set search_path = pg_catalog
as $$
  select
    to_regclass('public.order_inventory_reservations') is not null
    and exists (
      select 1 from pg_enum
      where enumtypid = to_regtype('public.payment_status') and enumlabel = 'REVIEW_REQUIRED'
    )
    and exists (
      select 1 from pg_trigger
      where tgrelid = to_regclass('public.orders')
        and tgname = 'orders_guard_payment_review' and tgenabled in ('O', 'A')
    )
    and not exists (
      select 1 from unnest(array[
        'public.place_order_atomic_v2(jsonb,jsonb)',
        'public.has_verified_inventory_reservation(uuid)',
        'public.reconcile_payment_outcome(uuid,text,text,text,text,jsonb,jsonb)',
        'public.find_orders_needing_payment_reconciliation(integer,timestamptz,uuid)',
        'public.claim_stale_payment_cancellation(uuid,text,text)',
        'public.find_stale_orders_for_cleanup(timestamptz,integer,timestamptz,uuid)',
        'public.cancel_stale_order_safely_v2(uuid,text,text,text)',
        'public.claim_notification_delivery_v2(text,text,integer,jsonb)'
      ]) as required(signature)
      where has_function_privilege(current_user, to_regprocedure(signature), 'EXECUTE') is not true
    );
$$;
revoke execute on function public.backend_ready_20261212() from public, anon, authenticated;
grant execute on function public.backend_ready_20261212() to service_role;
