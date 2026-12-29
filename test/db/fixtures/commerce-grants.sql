-- Model Supabase client reads only in the disposable readiness databases.
grant select on public.orders, public.order_items, public.products,
  public.stores, public.vendor_profiles to authenticated;
