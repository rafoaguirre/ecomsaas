-- Keep older probes usable by rollback images. Check client capabilities as
-- authenticated, even though only the service role can call this probe.
create function public.backend_ready_20261229() returns boolean
language sql stable security invoker set search_path = pg_catalog as $$
  select public.backend_ready_20261226()
    and has_schema_privilege('authenticated', 'public', 'USAGE')
    -- RLS calls auth.uid(). Look up its OID without requiring the service
    -- role to access the managed auth schema.
    and exists (
      select from pg_proc
      where pronamespace = to_regnamespace('auth') and proname = 'uid' and pronargs = 0
        and has_function_privilege('authenticated', oid, 'EXECUTE')
    )
    -- Whole-row reads can use a table grant or equivalent column grants.
    and not exists (
      select from (values
        ('authenticated', 'public.orders'::regclass),
        ('authenticated', 'public.order_items'::regclass),
        (current_user, 'public.orders'::regclass),
        (current_user, 'public.order_items'::regclass),
        (current_user, 'public.vendor_profiles'::regclass),
        (current_user, 'public.stores'::regclass),
        (current_user, 'public.products'::regclass)
      ) as required(role_name, relation)
      join pg_attribute on attrelid = relation and attnum > 0 and not attisdropped
      where has_column_privilege(role_name, relation, attnum, 'SELECT') is not true
    )
    -- Accept column grants for dashboard projections and the invoker's update.
    and not exists (
      select from (values
        ('authenticated', 'public.vendor_profiles', 'SELECT', array[
          'id', 'user_id', 'verification_status', 'onboarding_completed']),
        ('authenticated', 'public.stores', 'SELECT', array[
          'id', 'vendor_profile_id', 'name', 'slug', 'description', 'email', 'phone_number',
          'store_type', 'is_active', 'address', 'metadata', 'created_at']),
        ('authenticated', 'public.products', 'SELECT', array[
          'id', 'store_id', 'name', 'slug', 'description', 'images', 'price_amount', 'price_currency',
          'availability', 'is_active', 'tags', 'inventory', 'created_at', 'updated_at']),
        (current_user, 'public.stores', 'UPDATE', array[
          'name', 'description', 'email', 'phone_number', 'phone_country_code', 'address',
          'store_type', 'is_active', 'operating_hours', 'metadata'])
      ) as required(role_name, table_name, action, columns)
      cross join lateral unnest(required.columns) as field(column_name)
      where has_column_privilege(role_name, table_name, column_name, action) is not true
    )
    and has_function_privilege('authenticated',
      to_regprocedure('public.buyer_store(public.orders)'), 'EXECUTE') is true
    and has_function_privilege('authenticated',
      to_regprocedure('public.vendor_paid_revenue(uuid,date,date)'), 'EXECUTE') is true
    and has_function_privilege('authenticated',
      to_regprocedure('public.store_is_active(uuid)'), 'EXECUTE') is true
    and has_function_privilege(current_user,
      to_regprocedure('public.edit_store_settings(uuid,uuid,jsonb,jsonb)'), 'EXECUTE') is true;
$$;
revoke all on function public.backend_ready_20261229() from public, anon, authenticated;
grant execute on function public.backend_ready_20261229() to service_role;
