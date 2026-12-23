-- Changing a destination must not create a second open reservation from another
-- device. Keep the existing per-attempt lock and direct-order receipt contract.
create or replace function public.place_order_atomic_v2(p_order jsonb, p_items jsonb)
returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  placement_id uuid := (p_order->>'id')::uuid;
  buyer uuid := (p_order->>'user_id')::uuid;
  shop uuid := (p_order->>'store_id')::uuid;
  is_new boolean;
  placed jsonb;
  basket jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(placement_id::text, 0));
  is_new := not exists (select 1 from public.orders where id = placement_id);
  if is_new and p_order->'metadata'->>'paymentSetup' = 'started'
     and p_order->'fulfillment'->>'type' = 'SHIPPING' then
    perform pg_advisory_xact_lock(hashtextextended(buyer::text || shop::text, 2));
    select jsonb_object_agg(product_id, units) into basket from (
      select (item->>'product_id')::uuid product_id, sum((item->>'quantity')::bigint) units
      from jsonb_array_elements(p_items) item group by 1
    ) items;
    if exists (
      select from public.orders o
      where o.user_id = buyer and o.store_id = shop
        and o.metadata->>'paymentSetup' = 'started' and o.fulfillment->>'type' = 'SHIPPING'
        and o.payment->>'status' is distinct from 'PAID'
        and not (o.status = 'CANCELLED' and o.payment->>'status' is not distinct from 'CANCELLED')
        and basket = (
          select jsonb_object_agg(product_id, units) from (
            select product_id, sum(quantity) units from public.order_items
            where order_id = o.id group by product_id
          ) items
        )
    ) then
      raise exception 'Existing checkout requires review' using errcode = 'P0001';
    end if;
  end if;
  placed := public.place_order_atomic(p_order, p_items);
  if is_new and p_order->'metadata'->>'paymentSetup' = 'not_started' then
    insert into public.orders_without_payment_setup values (placement_id);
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

  gate := public.check_checkout_payment(p_order_id,p_user_id,p_store_id,p_intent,
    p_fingerprint,p_amount,p_currency,null,null);
  if gate is distinct from 'ready' then return gate; end if;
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
  select public.backend_ready_20261224() and has_function_privilege(current_user,
    to_regprocedure('public.correct_checkout_shipping(uuid,uuid,uuid,text,text,bigint,text,jsonb,jsonb,text)'), 'EXECUTE');
$$;
revoke all on function public.backend_ready_20261225() from public,anon,authenticated;
grant execute on function public.backend_ready_20261225() to service_role;
