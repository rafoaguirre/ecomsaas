-- Run a private copy against a TEST project only. No schema or auth changes.
-- Supply three dedicated vendor Auth user IDs in the order below. Preview first.
-- See docs/PORTFOLIO_DEMO.md. This is deliberately not a migration.
do $catalog$
declare
  mode constant text := 'preview'; -- 'preview' or 'apply-test-catalog'
  -- In order: Atlantic Roasters, Northline Living, Harbour & Field.
  owners constant uuid[] := array[null, null, null]::uuid[];
  marker constant text := 'portfolio-v1';
  shop record;
  item record;
  vendor uuid;
  shop_id uuid;
  fresh boolean;
  new_stores integer := 0;
  new_products integer := 0;
begin
  if mode is null or mode not in ('preview', 'apply-test-catalog') then
    raise exception 'Invalid demo mode';
  end if;
  if cardinality(owners) <> 3 or (select count(distinct id) from unnest(owners) id) <> 3 then
    raise exception 'Supply three distinct test vendor user IDs';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('ecomsaas:portfolio', 0)) then
    raise exception 'Another demo import is running';
  end if;

  for shop in select * from (values
    (1, 'Atlantic Roasters', 'atlantic-roasters', 'Halifax', 'NS', 'CAFETERIA',
      'Small-batch whole beans for slow mornings, from bright single origins to a coastal espresso blend.'),
    (2, 'Northline Living', 'northline-living', 'Charlottetown', 'PE', 'GENERAL',
      'Wheel-thrown stoneware in soft mineral glazes, made for the everyday table.'),
    (3, 'Harbour & Field', 'harbour-and-field', 'Saint John', 'NB', 'GENERAL',
      'Warm knitwear and sturdy canvas carryalls for the trail, the ferry and the long way home.')
  ) as s(position, name, slug, city, province, category, description) order by position loop
    select v.id into vendor from public.vendor_profiles v
      join public.profiles p on p.id = v.user_id
      join auth.users u on u.id = p.id
      where p.id = owners[shop.position] and p.role = 'Vendor' and p.account_status = 'Active'
        and u.raw_app_meta_data->>'role' = 'Vendor' and u.email_confirmed_at is not null
      for update of v;
    if vendor is null then
      raise exception 'Expected a confirmed active test vendor for %', shop.name;
    end if;

    -- Never adopt a matching slug or attach a second shop to an existing vendor.
    select id into shop_id from public.stores
      where vendor_profile_id = vendor and slug = shop.slug and metadata->>'catalog' = marker;
    fresh := shop_id is null;
    if exists (select from public.stores where (vendor_profile_id = vendor or slug = shop.slug)
        and id is distinct from shop_id) then
      raise exception 'Vendor or slug already in use for %', shop.name;
    end if;

    if fresh then
      new_stores := new_stores + 1;
      if mode = 'apply-test-catalog' then
        insert into public.stores(vendor_profile_id, name, slug, description, store_type, address, metadata)
        values (vendor, shop.name, shop.slug, shop.description, shop.category::public.store_type,
          jsonb_build_object('street','1 Sample Lane','postalCode','A1A 1A1','city',shop.city,'province',shop.province,'country','CA'),
          jsonb_build_object('catalog',marker,'cover','/catalog/' || shop.slug || '.webp'))
        returning id into shop_id;
      end if;
    end if;

    for item in select * from (values
      (1, 'first-light', 'First Light', 2100, 'Light roast', 'A 340 g bag of whole beans from Ethiopia. Bergamot, peach and a clean tea finish for pour-over.'),
      (1, 'breakwater', 'Breakwater Espresso', 2250, 'Espresso', 'A syrupy blend of Brazilian and Colombian beans with notes of cocoa and toasted hazelnut. 340 g.'),
      (1, 'fog-bank', 'Fog Bank Decaf', 2350, 'Decaf', 'Water-processed Colombian coffee with red apple sweetness and a soft caramel finish. 340 g.'),
      (1, 'tidal', 'Tidal House Blend', 1950, 'Medium roast', 'Milk chocolate and brown sugar in a balanced daily filter blend. Whole bean, 340 g.'),
      (1, 'south-shore', 'South Shore', 2400, 'Single origin', 'Washed Guatemalan beans with a mellow maple sweetness and notes of orange peel. 340 g.'),
      (1, 'night-watch', 'Night Watch', 2050, 'Dark roast', 'A bold, low-acidity roast for the French press. Dark chocolate, toasted almond and molasses. 340 g.'),
      (2, 'oat-mug', 'Oatmeal Stoneware Mug', 3400, '350 ml', 'Speckled stoneware with a generous handle and satin oat glaze. Fired in small batches.'),
      (2, 'fern-vase', 'Fern Bud Vase', 4600, '18 cm', 'A narrow neck holds a single stem upright. Hand-finished in a deep botanical green.'),
      (2, 'clay-bowl', 'Terracotta Breakfast Bowl', 3000, '16 cm', 'A footed bowl with a warm clay exterior and a gently curved rim for granola or soup.'),
      (2, 'tide-mug', 'Tide Espresso Cup', 2600, '110 ml', 'A compact cup with a deep blue glaze and a thick wall that keeps your espresso warm.'),
      (2, 'sand-vase', 'Dune Bottle Vase', 5200, '22 cm', 'A soft ivory silhouette with a slender opening for a few branches or dried grasses.'),
      (2, 'sage-bowl', 'Sage Serving Bowl', 5800, '24 cm', 'A wide, low bowl for sharing salads and pasta. Each piece has a hand-dipped sage glaze.'),
      (3, 'rust-cap', 'Ferry Watch Cap', 3800, 'Merino', 'A ribbed merino beanie in burnt orange with a deep fold-over cuff. One size.'),
      (3, 'moss-tote', 'Field Tote', 6800, 'Canvas', 'An olive canvas bag with reinforced handles and a front pocket. Holds 18 litres.'),
      (3, 'navy-cap', 'Breakwater Beanie', 4200, 'Wool blend', 'A dense navy fisherman knit for windy walks along the shore. One size.'),
      (3, 'sand-tote', 'Market Carryall', 5400, 'Canvas', 'Natural cotton canvas with a wide base and comfortable shoulder straps. Holds 15 litres.'),
      (3, 'spruce-cap', 'Spruce Trail Hat', 3600, 'Cotton', 'A breathable green rib knit with a soft cuff for cool spring mornings. One size.'),
      (3, 'red-tote', 'Dockside Tote', 6200, 'Canvas', 'Brick red canvas, double-stitched seams and a handy outside pocket. Holds 16 litres.')
    ) as i(position, slug, name, cents, tag, description) where i.position = shop.position loop
      if not fresh then
        -- Stock, prices, activation and orders may have changed since the first run.
        -- Never replace a missing/renamed product or restore inventory implicitly.
        if not exists (select from public.products where store_id = shop_id and slug = item.slug
            and metadata->>'catalog' = marker) then
          raise exception 'Incomplete or conflicting catalog for %. Review manually.', shop.name;
        end if;
        continue;
      end if;
      new_products := new_products + 1;
      if mode = 'apply-test-catalog' then
        insert into public.products(store_id, name, slug, description, price_amount, price_currency,
          images, inventory, tags, metadata)
        values (shop_id, item.name, item.slug, item.description, item.cents, 'CAD',
          jsonb_build_array(jsonb_build_object('src','/catalog/' || item.slug || '.webp',
            'alt',item.name,'directory','catalog','type','image/webp','main',true)),
          '{"trackQuantity":true,"quantity":36,"lowStockThreshold":5}',
          array[item.tag], jsonb_build_object('catalog',marker));
      end if;
    end loop;
  end loop;
  raise notice '%: % new stores, % new products', mode, new_stores, new_products;
end
$catalog$;
