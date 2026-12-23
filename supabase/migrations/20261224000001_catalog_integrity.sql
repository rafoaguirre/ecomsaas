-- Vendor reads keep their existing owner policy, even for hidden listings.
alter policy "Anyone can read available products" on public.products
  to authenticated using (
    is_active and availability <> 'OUT_OF_STOCK' and exists (
      select from public.stores s where s.id = products.store_id and s.is_active
    )
  );

-- The service role bypasses RLS. Filter before counting, sorting or paging.
-- Only the computed availability crosses the shopper boundary.
create view public.catalog_products_v1 with (security_invoker = true) as
select p.id, p.store_id, p.name, p.slug, p.description, p.price_amount, p.price_currency,
       p.compare_at_price_amount, p.compare_at_price_currency, p.images, p.category_id,
       p.tags, p.created_at, p.updated_at, p.metadata->>'catalog' = 'portfolio-v1' as portfolio,
       case when p.availability = 'AVAILABLE' and p.inventory->>'trackQuantity' = 'true'
         and (jsonb_typeof(p.inventory->'quantity') = 'number'
           and p.inventory->'quantity' > '0'::jsonb) is not true
         then 'OUT_OF_STOCK' else p.availability::text end as availability
from public.products p join public.stores s on s.id = p.store_id
where p.is_active and s.is_active;

revoke all on public.catalog_products_v1 from public, anon, authenticated, service_role;
grant select on public.catalog_products_v1 to service_role;

-- Fixed projection, no caller-supplied filters. Both markers and the reviewed store/product
-- pair are required. Display slugs replace database identifiers even in the server response.
create or replace function public.portfolio_catalog_v1() returns jsonb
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
    from shops s join public.catalog_products_v1 p on p.store_id = s.id and p.slug = any(s.items)
    where p.portfolio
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

-- Serialize only the initial setup command. The ordinary multi-store API is separate.
create function public.complete_initial_store(p_user_id uuid, p_store jsonb)
returns public.stores language plpgsql security invoker set search_path = pg_catalog as $$
declare
  vendor public.vendor_profiles%rowtype;
  shop public.stores%rowtype;
begin
  select * into strict vendor from public.vendor_profiles
    where user_id = p_user_id and id = (p_store->>'vendor_profile_id')::uuid for update;
  -- Match the dashboard selection, including hidden stores and partial legacy saves.
  select * into shop from public.stores where vendor_profile_id = vendor.id
    order by created_at, id limit 1 for update;
  if not found then
    if vendor.onboarding_completed then
      raise exception 'Completed profile has no store' using errcode = '40001';
    end if;
    insert into public.stores(id, vendor_profile_id, name, slug, description, email, phone_number,
        phone_country_code, address, store_type, operating_hours, metadata, is_active)
    values ((p_store->>'id')::uuid, vendor.id, p_store->>'name', p_store->>'slug', p_store->>'description',
        p_store->>'email', p_store->>'phone_number', p_store->>'phone_country_code',
        p_store->'address', (p_store->>'store_type')::public.store_type,
        nullif(p_store->'operating_hours','null'::jsonb), p_store->'metadata', false)
    returning * into shop;
  end if;
  if not vendor.onboarding_completed then
    update public.vendor_profiles set onboarding_completed = true where id = vendor.id;
  end if;
  return shop;
end;
$$;
revoke all on function public.complete_initial_store(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.complete_initial_store(uuid,jsonb) to service_role;

-- Compare just the submitted fields against the version the editor saw.
-- Lock before comparing so independent edits and stock changes can coexist.
create function public.edit_catalog_product(
  p_id uuid, p_store_id uuid, p_expected jsonb, p_changes jsonb
) returns public.products language plpgsql security invoker set search_path = pg_catalog as $$
declare
  current_product public.products%rowtype;
  original public.products%rowtype;
  edited public.products%rowtype;
  field text;
begin
  select * into current_product from public.products
    where id = p_id and store_id = p_store_id for update;
  if not found then
    raise exception 'Product changed' using errcode = '40001';
  end if;
  -- Convert minor units and UUIDs using the column types before comparison.
  original := jsonb_populate_record(null::public.products, p_expected);
  for field in select jsonb_object_keys(p_changes) loop
    if field not in ('name','description','price_amount','price_currency',
        'compare_at_price_amount','compare_at_price_currency','category_id','supplier_id',
        'images','availability','inventory','tags','metadata','is_active')
       or (p_expected ? field) is not true then
      raise exception 'Invalid catalog edit' using errcode = '22023';
    end if;
    if to_jsonb(current_product)->field is distinct from to_jsonb(original)->field then
      raise exception 'Product changed' using errcode = '40001';
    end if;
  end loop;
  edited := jsonb_populate_record(current_product, p_changes);
  update public.products set
    name = edited.name, description = edited.description,
    price_amount = edited.price_amount, price_currency = edited.price_currency,
    compare_at_price_amount = edited.compare_at_price_amount,
    compare_at_price_currency = edited.compare_at_price_currency,
    category_id = edited.category_id, supplier_id = edited.supplier_id,
    images = edited.images, availability = edited.availability,
    inventory = edited.inventory, tags = edited.tags, metadata = edited.metadata,
    is_active = edited.is_active
  where id = p_id returning * into edited;
  return edited;
end;
$$;
revoke all on function public.edit_catalog_product(uuid,uuid,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.edit_catalog_product(uuid,uuid,jsonb,jsonb) to service_role;

create function public.backend_ready_20261224() returns boolean
language sql stable security invoker set search_path = pg_catalog as $$
  select public.backend_ready_20261223()
    and has_table_privilege(current_user,'public.catalog_products_v1','SELECT')
    and has_function_privilege(current_user,to_regprocedure(
      'public.complete_initial_store(uuid,jsonb)'),'EXECUTE')
    and has_function_privilege(current_user,to_regprocedure(
      'public.edit_catalog_product(uuid,uuid,jsonb,jsonb)'),'EXECUTE');
$$;
revoke all on function public.backend_ready_20261224() from public,anon,authenticated;
grant execute on function public.backend_ready_20261224() to service_role;
