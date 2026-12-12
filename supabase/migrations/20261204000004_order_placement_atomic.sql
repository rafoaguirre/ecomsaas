-- Keep reservation, reference allocation and aggregate persistence in one
-- transaction. Retrying an already committed placement ID cannot reserve twice.
create or replace function public.place_order_atomic(p_order jsonb, p_items jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_order_id uuid := (p_order->>'id')::uuid;
  v_reference text;
  v_stock_items jsonb;
  v_existing public.orders%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended(v_order_id::text, 0));
  select * into v_existing from public.orders where id = v_order_id;
  if found then
    if v_existing.store_id is distinct from (p_order->>'store_id')::uuid
       or v_existing.user_id is distinct from (p_order->>'user_id')::uuid then
      raise exception 'Placement identity conflict' using errcode = '40001';
    end if;
  else
    if p_order->>'status' is distinct from 'PLACED'
       or p_order->'payment'->>'status' is distinct from 'PENDING'
       or jsonb_typeof(p_items) is distinct from 'array'
       or jsonb_array_length(p_items) = 0 then
      raise exception 'Invalid new order placement' using errcode = '22023';
    end if;
    select jsonb_agg(jsonb_build_object('product_id', item->>'product_id', 'quantity', item->'quantity'))
      into v_stock_items from jsonb_array_elements(p_items) item;
    perform public.reserve_stock_batch(v_stock_items);
    v_reference := public.next_order_reference((p_order->>'store_id')::uuid);
    perform public.save_order_atomic(
      p_order || jsonb_build_object('reference_id', v_reference), p_items, null
    );
  end if;
  return (
    select to_jsonb(o) || jsonb_build_object('order_items',
      coalesce((select jsonb_agg(to_jsonb(i)) from public.order_items i where i.order_id = o.id), '[]'::jsonb))
    from public.orders o where o.id = v_order_id
  );
end;
$$;

revoke execute on function public.place_order_atomic(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.place_order_atomic(jsonb, jsonb) to service_role;

-- The API chooses whether it will contact a provider. User-controlled metadata
-- must never turn an uncertain provider setup into a safe inventory release.
create or replace function public.guard_order_payment_setup()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_setting('role', true) in ('anon', 'authenticated') then
    if (tg_op = 'INSERT' and new.metadata ? 'paymentSetup')
       or (tg_op = 'UPDATE' and new.metadata->'paymentSetup' is distinct from old.metadata->'paymentSetup') then
      raise exception 'Payment setup state is managed by the backend' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists orders_guard_payment_setup on public.orders;
create trigger orders_guard_payment_setup before insert or update on public.orders
for each row execute function public.guard_order_payment_setup();

-- Older workers cannot prove provider cancellation. During a rolling upgrade
-- they may expire cash orders, while electronic orders wait for a new worker.
create or replace function public.cancel_order_and_release_inventory(
  p_order jsonb, p_items jsonb, p_expected_status text default null
) returns void language plpgsql set search_path = public as $$
declare
  v_order public.orders%rowtype;
begin
  select * into v_order from public.orders where id = (p_order->>'id')::uuid;
  if not found or v_order.payment->>'method' is distinct from 'CASH'
     or v_order.payment->>'provider' is not null
     or v_order.payment->>'providerPaymentId' is not null then
    raise exception 'Electronic cleanup requires provider-aware worker' using errcode = '40001';
  end if;
  perform public.cancel_stale_order_safely(v_order.id,
    coalesce(p_expected_status, v_order.status::text), v_order.payment->>'status', null);
end;
$$;

revoke execute on function public.cancel_order_and_release_inventory(jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.cancel_order_and_release_inventory(jsonb, jsonb, text) to service_role;
