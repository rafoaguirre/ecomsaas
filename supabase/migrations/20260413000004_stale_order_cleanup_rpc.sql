-- Phase 7.4: Stale-order cleanup transaction helpers
--
-- Restores reserved inventory and persists the order cancellation within the
-- same database transaction so worker cleanup cannot partially succeed.

create or replace function public.release_stock_batch(
  p_items jsonb
) returns void as $$
declare
  v_item jsonb;
begin
  for v_item in select * from jsonb_array_elements(p_items)
  loop
    if (v_item->>'quantity')::int <= 0 then
      raise exception 'Quantity must be positive for product %', v_item->>'product_id'
        using errcode = 'P0001';
    end if;

    update public.products
    set
      inventory = jsonb_set(
        inventory,
        '{quantity}',
        to_jsonb((inventory->>'quantity')::int + (v_item->>'quantity')::int)
      ),
      updated_at = now()
    where id = (v_item->>'product_id')::uuid
      and inventory is not null
      and (inventory->>'trackQuantity')::boolean = true;
    -- Products that do not track inventory are intentionally skipped.
  end loop;
end;
$$ language plpgsql;

revoke execute on function public.release_stock_batch(jsonb) from public;
revoke execute on function public.release_stock_batch(jsonb) from anon;
revoke execute on function public.release_stock_batch(jsonb) from authenticated;
grant execute on function public.release_stock_batch(jsonb) to service_role;

create or replace function public.cancel_order_and_release_inventory(
  p_order jsonb,
  p_items jsonb,
  p_expected_status text default null
) returns void as $$
begin
  perform public.save_order_atomic(p_order, p_items, p_expected_status);
  perform public.release_stock_batch(p_items);
end;
$$ language plpgsql;

revoke execute on function public.cancel_order_and_release_inventory(jsonb, jsonb, text) from public;
revoke execute on function public.cancel_order_and_release_inventory(jsonb, jsonb, text) from anon;
revoke execute on function public.cancel_order_and_release_inventory(jsonb, jsonb, text) from authenticated;
grant execute on function public.cancel_order_and_release_inventory(jsonb, jsonb, text) to service_role;