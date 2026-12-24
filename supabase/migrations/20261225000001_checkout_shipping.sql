-- A refused attempt must stay refused even if its HTTP reply was lost and
-- the winning order has since been settled. Keep only server-derived IDs.
create table public.checkout_conflicts (
  attempt_order_id uuid primary key,
  buyer_id uuid not null,
  store_id uuid not null,
  existing_order_id uuid not null,
  check (attempt_order_id <> existing_order_id)
);
alter table public.checkout_conflicts enable row level security;
revoke all on public.checkout_conflicts from public, anon, authenticated, service_role;
grant select, insert on public.checkout_conflicts to service_role;

-- Compare quantities independently of line order, split lines and destination.
-- Callers hold the buyer/store lock. Never use this lookup as a payment receipt.
create function public.open_shipping_checkout(
  p_user_id uuid, p_store_id uuid, p_basket jsonb, p_exclude uuid
) returns uuid language sql stable security invoker set search_path = pg_catalog as $$
  select o.id from public.orders o
  where o.user_id = p_user_id and o.store_id = p_store_id and o.id is distinct from p_exclude
    and o.metadata->>'paymentSetup' = 'started' and o.fulfillment->>'type' = 'SHIPPING'
    and o.payment->>'status' is distinct from 'PAID'
    and not (o.status = 'CANCELLED' and o.payment->>'status' is not distinct from 'CANCELLED')
    and p_basket = (
      select jsonb_object_agg(product_id, units) from (
        select product_id, sum(quantity) units from public.order_items
        where order_id = o.id group by product_id
      ) items
    )
  order by o.created_at, o.id limit 1;
$$;
revoke all on function public.open_shipping_checkout(uuid,uuid,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.open_shipping_checkout(uuid,uuid,jsonb,uuid) to service_role;

-- Catalog validation can fail before placement, for example when the first
-- reservation took the last unit. Use the same locks and refusal in both paths.
create function public.record_shipping_conflict(
  p_attempt uuid, p_buyer uuid, p_store uuid, p_items jsonb
) returns boolean language plpgsql security invoker set search_path = pg_catalog as $$
declare
  existing_id uuid;
  basket jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_attempt::text, 0));
  if exists (select from public.checkout_conflicts where attempt_order_id = p_attempt)
    then return true; end if;
  if exists (select from public.orders where id = p_attempt) then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_buyer::text || p_store::text, 2));
  select jsonb_object_agg(product_id, units) into basket from (
    select (item->>'product_id')::uuid product_id, sum((item->>'quantity')::bigint) units
    from jsonb_array_elements(p_items) item group by 1
  ) items;
  existing_id := public.open_shipping_checkout(p_buyer, p_store, basket, null);
  if existing_id is null then return false; end if;
  insert into public.checkout_conflicts(attempt_order_id, buyer_id, store_id, existing_order_id)
    values (p_attempt, p_buyer, p_store, existing_id);
  return true;
end;
$$;
revoke all on function public.record_shipping_conflict(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.record_shipping_conflict(uuid,uuid,uuid,jsonb) to service_role;

-- Return a conflict result instead of raising so the refusal commits before
-- the API returns 409. Take the attempt lock even for an edited replay.
create function public.place_order_atomic_v3(p_order jsonb, p_items jsonb)
returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  placement_id uuid := (p_order->>'id')::uuid;
  buyer uuid := (p_order->>'user_id')::uuid;
  shop uuid := (p_order->>'store_id')::uuid;
  is_new boolean;
  placed jsonb;
begin
  if p_order->'metadata'->>'paymentSetup' = 'started'
     and p_order->'fulfillment'->>'type' = 'SHIPPING' then
    if public.record_shipping_conflict(placement_id, buyer, shop, p_items)
      then return '{"conflict":true}'::jsonb; end if;
  else
    perform pg_advisory_xact_lock(hashtextextended(placement_id::text, 0));
    if exists (select from public.checkout_conflicts where attempt_order_id = placement_id)
      then return '{"conflict":true}'::jsonb; end if;
  end if;
  is_new := not exists (select 1 from public.orders where id = placement_id);
  placed := public.place_order_atomic(p_order, p_items);
  if is_new and p_order->'metadata'->>'paymentSetup' = 'not_started' then
    insert into public.orders_without_payment_setup values (placement_id);
  end if;
  return placed;
end;
$$;
revoke all on function public.place_order_atomic_v3(jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.place_order_atomic_v3(jsonb,jsonb) to service_role;

-- Rollback images expect the old exception contract. They must still respect
-- durable refusals committed by v3. Only the v3 caller records new refusals.
create or replace function public.place_order_atomic_v2(p_order jsonb, p_items jsonb)
returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  placed jsonb := public.place_order_atomic_v3(p_order, p_items);
begin
  if placed->>'conflict' = 'true' then
    raise exception 'Existing checkout requires review' using errcode = 'P0001';
  end if;
  return placed;
end;
$$;

-- Reuse the exact approval gate without issuing an approval. It locks the order,
-- checks the owner, payment ledger, expiry, cancellation claim and reservation,
-- and refuses an outstanding approval. The lock lasts through the narrow update.
create function public.correct_checkout_shipping(
  p_order_id uuid, p_user_id uuid, p_store_id uuid, p_intent text, p_fingerprint text,
  p_amount bigint, p_currency text, p_original jsonb, p_replacement jsonb, p_next_fingerprint text
) returns text language plpgsql security invoker set search_path = pg_catalog as $$
declare
  gate text;
  basket jsonb;
  destination jsonb := p_replacement->'address';
begin
  if (p_next_fingerprint ~ '^[a-f0-9]{64}$' and p_next_fingerprint <> p_fingerprint
      and jsonb_typeof(p_replacement) = 'object' and jsonb_typeof(destination) = 'object'
      and p_replacement - 'recipientName' - 'address' = '{}'::jsonb
      and destination - array['street','city','province','country','postalCode'] = '{}'::jsonb
      and p_replacement <> p_original) is not true then return 'review'; end if;
  if exists (
    select from unnest(array[p_replacement->'recipientName', destination->'street',
      destination->'city', destination->'province', destination->'country', destination->'postalCode']) field
    where (jsonb_typeof(field) = 'string' and length(btrim(field #>> '{}')) between 1 and 160
           and (field #>> '{}') !~ '[[:cntrl:]]') is not true
  ) then return 'review'; end if;

  -- Pre-upgrade orders can already share a basket with different destinations.
  -- Serialize with placement before taking the order lock and leave both intact.
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || p_store_id::text, 2));
  gate := public.check_checkout_payment(p_order_id,p_user_id,p_store_id,p_intent,
    p_fingerprint,p_amount,p_currency,null,null);
  if gate is distinct from 'ready' then return gate; end if;
  select jsonb_object_agg(product_id, units) into basket from (
    select product_id, sum(quantity) units from public.order_items
    where order_id = p_order_id group by product_id
  ) items;
  if basket is null or public.open_shipping_checkout(p_user_id, p_store_id, basket, p_order_id) is not null
    then return 'review'; end if;
  update public.orders set fulfillment = fulfillment || p_replacement,
    metadata = jsonb_set(metadata, '{fingerprint}', to_jsonb(p_next_fingerprint)),
    updated_at = clock_timestamp()
  where id = p_order_id and fulfillment = p_original || '{"type":"SHIPPING"}'::jsonb
    and fulfillment->>'type' = 'SHIPPING' and fulfillment->'address'->'street2' is null;
  if not found then return 'review'; end if;
  return 'updated';
end;
$$;
revoke all on function public.correct_checkout_shipping(uuid,uuid,uuid,text,text,bigint,text,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.correct_checkout_shipping(uuid,uuid,uuid,text,text,bigint,text,jsonb,jsonb,text) to service_role;

create function public.backend_ready_20261225() returns boolean
language sql stable security invoker set search_path = pg_catalog as $$
  select public.backend_ready_20261224()
    and has_table_privilege(current_user,'public.checkout_conflicts','SELECT')
    and has_table_privilege(current_user,'public.checkout_conflicts','INSERT')
    and has_function_privilege(current_user,to_regprocedure('public.place_order_atomic_v3(jsonb,jsonb)'), 'EXECUTE')
    and has_function_privilege(current_user,to_regprocedure('public.record_shipping_conflict(uuid,uuid,uuid,jsonb)'), 'EXECUTE')
    and has_function_privilege(current_user,to_regprocedure('public.open_shipping_checkout(uuid,uuid,jsonb,uuid)'), 'EXECUTE')
    and has_function_privilege(current_user,
    to_regprocedure('public.correct_checkout_shipping(uuid,uuid,uuid,text,text,bigint,text,jsonb,jsonb,text)'), 'EXECUTE');
$$;
revoke all on function public.backend_ready_20261225() from public,anon,authenticated;
grant execute on function public.backend_ready_20261225() to service_role;
