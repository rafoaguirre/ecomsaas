-- Durable delivery idempotency for notification-style side effects.
-- Used by API email handlers and worker-triggered low-stock alerts.

create table if not exists public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  channel text not null,
  idempotency_key text not null,
  status text not null default 'pending'
    check (status in ('pending', 'sent', 'failed')),
  metadata jsonb not null default '{}',
  claimed_at timestamptz not null default now(),
  delivered_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists notification_deliveries_channel_key_idx
  on public.notification_deliveries (channel, idempotency_key);

create index if not exists notification_deliveries_pending_idx
  on public.notification_deliveries (status, claimed_at desc);

drop trigger if exists notification_deliveries_updated_at on public.notification_deliveries;
create trigger notification_deliveries_updated_at
  before update on public.notification_deliveries
  for each row execute function public.update_updated_at();

alter table public.notification_deliveries enable row level security;

create or replace function public.claim_notification_delivery(
  p_channel text,
  p_idempotency_key text,
  p_lease_seconds integer default 300,
  p_metadata jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
security definer
as $$
declare
  claimed_id uuid;
begin
  insert into public.notification_deliveries (
    channel,
    idempotency_key,
    status,
    metadata,
    claimed_at,
    delivered_at,
    last_error
  )
  values (
    p_channel,
    p_idempotency_key,
    'pending',
    coalesce(p_metadata, '{}'::jsonb),
    now(),
    null,
    null
  )
  on conflict (channel, idempotency_key) do update
    set status = 'pending',
        metadata = public.notification_deliveries.metadata || coalesce(excluded.metadata, '{}'::jsonb),
        claimed_at = now(),
        delivered_at = null,
        last_error = null
    where public.notification_deliveries.status = 'failed'
       or (
         public.notification_deliveries.status = 'pending'
         and public.notification_deliveries.claimed_at <
           now() - make_interval(secs => greatest(coalesce(p_lease_seconds, 300), 1))
       )
  returning id into claimed_id;

  return claimed_id is not null;
end;
$$;

revoke execute on function public.claim_notification_delivery(text, text, integer, jsonb) from public, anon, authenticated;
grant execute on function public.claim_notification_delivery(text, text, integer, jsonb) to service_role;
