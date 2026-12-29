-- Keep older probes usable by rollback images. Check client capabilities as
-- authenticated, even though only the service role can call this probe.
create function public.backend_ready_20261229() returns boolean
language sql stable security invoker set search_path = pg_catalog as $$
  select public.backend_ready_20261226()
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
