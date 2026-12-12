-- A BEFORE trigger can update NEW, but its user id is not yet a valid
-- profiles foreign key. Keep both stages inside the same signup transaction.
create function public.set_signup_role()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.raw_app_meta_data := coalesce(new.raw_app_meta_data, '{}'::jsonb) ||
    jsonb_build_object('role', case when new.raw_user_meta_data->>'role' = 'Vendor'
      then 'Vendor' else 'Customer' end);
  return new;
end;
$$;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  safe_role public.user_role := case when new.raw_app_meta_data->>'role' = 'Vendor'
    then 'Vendor'::public.user_role else 'Customer'::public.user_role end;
begin
  insert into public.profiles (id, email, full_name, role)
    values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', ''), safe_role);
  if safe_role = 'Vendor' then
    insert into public.vendor_profiles (user_id, business_name)
      values (new.id, coalesce(new.raw_user_meta_data->>'business_name', 'My Business'));
  end if;
  return new;
end;
$$;

revoke execute on function public.set_signup_role() from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_set_role before insert on auth.users
  for each row execute function public.set_signup_role();
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();
