-- A store row includes the private address and metadata. Keep direct reads owner-only.
drop policy "Anyone can read active stores" on public.stores;

-- Product listings need only the active flag, independent of store row access.
create function public.store_is_active(p_store_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select exists (select from public.stores where id = p_store_id and is_active);
$$;
revoke all on function public.store_is_active(uuid) from public, anon;
grant execute on function public.store_is_active(uuid) to authenticated;

alter policy "Anyone can read available products" on public.products
  to authenticated using (
    is_active and availability <> 'OUT_OF_STOCK' and public.store_is_active(store_id)
  );

-- Computed field on orders for buyer history and invoices, even after deactivation.
-- Verify the stored order. A caller could supply a composite with a different store or buyer.
create function public.buyer_store(public.orders) returns jsonb
language sql stable security definer set search_path = pg_catalog as $$
  select jsonb_build_object('name', s.name, 'email', s.email, 'address', s.address)
  from public.orders o join public.stores s on s.id = o.store_id
  where o.id = ($1).id and o.user_id = auth.uid();
$$;
revoke all on function public.buyer_store(public.orders) from public, anon;
grant execute on function public.buyer_store(public.orders) to authenticated;
