-- Forward repair for installations that already recorded the earlier 00001.
-- Replace the affected definitions in a new version so migration ledgers apply
-- these eligibility and cancellation changes to existing databases.
-- Select eligibility before the PostgREST response limit is applied. Include
-- existing paid summaries lacking a paid ledger entry so earlier partial writes
-- are repaired too. Healthy paid orders cannot starve the bounded batch.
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
      o.payment->>'status' in ('PENDING', 'INITIATED', 'PROCESSING', 'FAILED')
      or (o.payment->>'status' = 'PAID' and not exists (
        select 1 from public.payments p
        where p.order_id = o.id and p.provider = 'stripe'
          and p.provider_payment_id = o.payment->>'providerPaymentId' and p.status::text = 'PAID'
      ))
    )
  order by date_trunc('milliseconds', o.created_at), o.id
  limit greatest(1, least(coalesce(p_limit, 100), 500));
$$;

revoke execute on function public.find_orders_needing_payment_reconciliation(integer, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.find_orders_needing_payment_reconciliation(integer, timestamptz, uuid) to service_role;

-- The application confirms provider cancellation before entering this RPC.
-- Recheck the latest local payment under lock, then release the actual stored
-- order lines. A concurrent webhook or repeated cleanup cannot release twice.
create or replace function public.cancel_stale_order_safely(
  p_order_id uuid,
  p_expected_status text,
  p_expected_payment_status text,
  p_expected_provider_payment_id text
) returns void
language plpgsql
set search_path = public
as $$
declare
  current_order public.orders%rowtype;
  reserved_items jsonb;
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
    or (current_order.metadata->>'paymentSetup' is distinct from 'not_started' and (
      current_order.payment->>'method' is distinct from 'CASH'
      or current_order.payment->>'provider' is not null
    ))
  ) then
    raise exception 'Unresolved payment setup requires manual review' using errcode = '40001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('product_id', product_id, 'quantity', quantity)), '[]'::jsonb)
  into reserved_items from public.order_items where order_id = current_order.id;

  update public.orders set
    status = 'CANCELLED',
    payment = current_order.payment || jsonb_build_object('status', 'CANCELLED'),
    updated_at = now()
  where id = current_order.id;
  perform public.release_stock_batch(reserved_items);
end;
$$;

revoke execute on function public.cancel_stale_order_safely(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.cancel_stale_order_safely(uuid, text, text, text) to service_role;

-- A JSON array is a single PostgREST result, independent of its row-count cap.
-- Ordering truncates to the same millisecond precision carried by JS Date.
create or replace function public.find_stale_orders_for_cleanup(
  p_placed_before timestamptz,
  p_limit integer default 100,
  p_after_created_at timestamptz default null,
  p_after_id uuid default null
) returns jsonb
language sql stable
set search_path = public
as $$
  select coalesce(jsonb_agg(page.row_data order by page.created_at_ms, page.id), '[]'::jsonb)
  from (
    select o.id, date_trunc('milliseconds', o.created_at) as created_at_ms,
      to_jsonb(o) || jsonb_build_object('order_items',
        coalesce((select jsonb_agg(to_jsonb(i)) from public.order_items i where i.order_id = o.id), '[]'::jsonb)) as row_data
    from public.orders o
    where o.status::text = 'PLACED'
      and o.created_at < p_placed_before
      and (p_after_created_at is null or
        (date_trunc('milliseconds', o.created_at), o.id) > (p_after_created_at, p_after_id))
    order by date_trunc('milliseconds', o.created_at), o.id
    limit greatest(1, least(coalesce(p_limit, 100), 500))
  ) page;
$$;

revoke execute on function public.find_stale_orders_for_cleanup(timestamptz, integer, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.find_stale_orders_for_cleanup(timestamptz, integer, timestamptz, uuid) to service_role;
