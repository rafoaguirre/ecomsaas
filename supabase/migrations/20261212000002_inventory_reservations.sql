-- Store what placement actually debited, including zero for untracked products.
-- Order item rows are replaced by save_order_atomic, so their IDs cannot be the
-- durable reservation key. Historical tracking settings cannot be reconstructed
-- from today's inventory. Leave old placements unverified until reviewed.
create table public.order_inventory_reservations (
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete restrict,
  reserved_quantity integer not null check (reserved_quantity >= 0),
  primary key (order_id, product_id)
);
alter table public.order_inventory_reservations enable row level security;
revoke all on public.order_inventory_reservations from public, anon, authenticated;
grant select, insert on public.order_inventory_reservations to service_role;

-- Both placement versions use this transaction. Lock *all* products before
-- reserving, so even an untracked product cannot change tracking between the
-- debit and snapshot. Acquire locks in a consistent order across carts.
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
    perform 1 from public.products
      where id in (select (item->>'product_id')::uuid from jsonb_array_elements(p_items) item)
      order by id for update;
    select jsonb_agg(jsonb_build_object('product_id', item->>'product_id', 'quantity', item->'quantity'))
      into v_stock_items from jsonb_array_elements(p_items) item;
    perform public.reserve_stock_batch(v_stock_items);
    v_reference := public.next_order_reference((p_order->>'store_id')::uuid);
    perform public.save_order_atomic(
      p_order || jsonb_build_object('reference_id', v_reference), p_items, null
    );
    insert into public.order_inventory_reservations (order_id, product_id, reserved_quantity)
      select v_order_id, p.id,
        case when (p.inventory->>'trackQuantity')::boolean then sum(i.quantity) else 0 end
      from public.order_items i join public.products p on p.id = i.product_id
      where i.order_id = v_order_id group by p.id;
  end if;
  return (
    select to_jsonb(o) || jsonb_build_object('order_items',
      coalesce((select jsonb_agg(to_jsonb(i)) from public.order_items i where i.order_id = o.id), '[]'::jsonb))
    from public.orders o where o.id = v_order_id
  );
end;
$$;

-- Require a complete, consistent snapshot before contacting Stripe or
-- cancelling locally. Neither a replay nor a partial backfill proves a debit.
create function public.has_verified_inventory_reservation(p_order_id uuid)
returns boolean language sql stable set search_path = public as $$
  with ordered as (
    select product_id, sum(quantity) quantity from public.order_items
      where order_id = p_order_id group by product_id
  ), reserved as (
    select product_id, reserved_quantity from public.order_inventory_reservations
      where order_id = p_order_id
  )
  select exists (select 1 from ordered) and not exists (
    select 1 from ordered o full join reserved r using (product_id)
      where o.product_id is null or r.product_id is null
         or r.reserved_quantity not in (0, o.quantity)
  );
$$;
revoke all on function public.has_verified_inventory_reservation(uuid) from public, anon, authenticated;
grant execute on function public.has_verified_inventory_reservation(uuid) to service_role;

create or replace function public.claim_stale_payment_cancellation(
  p_order_id uuid, p_payment_status text, p_provider_payment_id text
) returns boolean language plpgsql set search_path = public as $$
begin
  perform 1 from public.orders where id = p_order_id and status = 'PLACED'
    and payment->>'status' = p_payment_status and p_payment_status in ('PENDING','INITIATED','FAILED','PROCESSING','CANCELLED')
    and payment->>'provider' = 'stripe' and payment->>'providerPaymentId' = p_provider_payment_id for update;
  if not found or not public.has_verified_inventory_reservation(p_order_id) then return false; end if;
  insert into public.stale_payment_cancellations values (p_order_id) on conflict do nothing;
  return true;
end;
$$;

create function public.cancel_stale_order_safely_v2(
  p_order_id uuid,
  p_expected_status text,
  p_expected_payment_status text,
  p_expected_provider_payment_id text
) returns bigint
language plpgsql
set search_path = public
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
  if not public.has_verified_inventory_reservation(p_order_id) then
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

-- Older API/worker images call the original void RPC during rollout.
create or replace function public.cancel_stale_order_safely(
  p_order_id uuid,
  p_expected_status text,
  p_expected_payment_status text,
  p_expected_provider_payment_id text
) returns void language plpgsql set search_path = public as $$
begin
  perform public.cancel_stale_order_safely_v2(
    p_order_id, p_expected_status, p_expected_payment_status, p_expected_provider_payment_id
  );
end;
$$;
