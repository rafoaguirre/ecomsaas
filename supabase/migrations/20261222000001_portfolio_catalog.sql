-- Marketplace reads already go through the API. Preserve signed-in reads and vendor policies.
-- Anonymous PostgREST clients must not be able to select the underlying catalog tables.
alter policy "Anyone can read active stores" on public.stores to authenticated;
alter policy "Anyone can read available products" on public.products to authenticated;

-- Fixed projection, no caller-supplied filters. Both markers and the reviewed store/product
-- pair are required. Display slugs replace database identifiers even in the server response.
create function public.portfolio_catalog_v1() returns jsonb
language sql stable security invoker set search_path = pg_catalog as $$
  with approved(shop, items) as (values
    ('atlantic-roasters', array['first-light','breakwater','fog-bank','tidal','south-shore','night-watch']),
    ('northline-living', array['oat-mug','fern-vase','clay-bowl','tide-mug','sand-vase','sage-bowl']),
    ('harbour-and-field', array['rust-cap','moss-tote','navy-cap','sand-tote','spruce-cap','red-tote'])
  ), shops as (
    select s.id, s.slug, s.name, s.description, s.store_type, s.created_at, s.address, a.items
    from public.stores s join approved a on a.shop = s.slug
    where s.is_active and s.metadata->>'catalog' = 'portfolio-v1'
  ), items as (
    select p.slug, p.name, p.description, p.price_amount, p.availability, p.tags, s.slug as shop
    from shops s join public.products p on p.store_id = s.id and p.slug = any(s.items)
    where p.is_active and p.metadata->>'catalog' = 'portfolio-v1'
      and p.price_currency = 'CAD' and p.price_amount between 1 and 99999999
  )
  select jsonb_build_object(
    'stores', coalesce((select jsonb_agg(jsonb_build_object(
      'id',slug,'slug',slug,'name',name,'description',coalesce(description,''),
      'storeType',store_type,'createdAt',created_at,'coverImage','/catalog/' || slug || '.webp',
      'address',jsonb_build_object('city',address->>'city','province',address->>'province','country',address->>'country')
    ) order by slug) from shops),'[]'::jsonb),
    'products', coalesce((select jsonb_agg(jsonb_build_object(
      'id',slug,'slug',slug,'storeId',shop,'name',name,'description',coalesce(description,''),
      'price',jsonb_build_object('amount',price_amount::text,'currency','CAD'),
      'availability',availability,'tags',coalesce(to_jsonb(tags),'[]'::jsonb),
      'images',jsonb_build_array(jsonb_build_object('src','/catalog/' || slug || '.webp','main',true))
    ) order by slug) from items),'[]'::jsonb)
  );
$$;
revoke execute on function public.portfolio_catalog_v1() from public, anon, authenticated;
grant execute on function public.portfolio_catalog_v1() to service_role;
