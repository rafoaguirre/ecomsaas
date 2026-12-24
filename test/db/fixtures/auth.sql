create role anon;
create role authenticated;
create role service_role bypassrls;
create schema auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(), email text not null, email_confirmed_at timestamptz,
  raw_user_meta_data jsonb, raw_app_meta_data jsonb
);
create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to service_role;
