-- Distinguish completed delivery from an active lease, and fence stale owners.
alter table public.notification_deliveries
  add column if not exists claim_token uuid not null default gen_random_uuid();

create or replace function public.claim_notification_delivery_v2(
  p_channel text,
  p_idempotency_key text,
  p_lease_seconds integer default 300,
  p_metadata jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token uuid;
  v_status text;
  v_claimed_at timestamptz;
  v_lease integer := greatest(coalesce(p_lease_seconds, 300), 1);
begin
  insert into public.notification_deliveries (
    channel, idempotency_key, status, metadata, claimed_at, claim_token
  ) values (
    p_channel, p_idempotency_key, 'pending', coalesce(p_metadata, '{}'::jsonb), now(), gen_random_uuid()
  )
  on conflict (channel, idempotency_key) do update
    set status = 'pending',
        metadata = public.notification_deliveries.metadata || excluded.metadata,
        claimed_at = now(),
        claim_token = excluded.claim_token,
        delivered_at = null,
        last_error = null
    where public.notification_deliveries.status = 'failed'
       or (public.notification_deliveries.status = 'pending'
           and public.notification_deliveries.claimed_at <= now() - make_interval(secs => v_lease))
  returning claim_token into v_token;

  if found then
    return jsonb_build_object('status', 'claimed', 'leaseToken', v_token);
  end if;

  select status, claimed_at into v_status, v_claimed_at
    from public.notification_deliveries
    where channel = p_channel and idempotency_key = p_idempotency_key
    for update;
  if v_status = 'sent' then
    return jsonb_build_object('status', 'already_sent');
  end if;
  return jsonb_build_object('status', 'busy', 'retryAfterSeconds',
    greatest(1, ceil(extract(epoch from v_claimed_at + make_interval(secs => v_lease) - now()))));
end;
$$;

revoke execute on function public.claim_notification_delivery_v2(text, text, integer, jsonb) from public, anon, authenticated;
grant execute on function public.claim_notification_delivery_v2(text, text, integer, jsonb) to service_role;

-- Preserve the boolean contract for running previous-version clients and rollback.
-- Both versions acquire the same lease and rotate its fencing token.
create or replace function public.claim_notification_delivery(
  p_channel text,
  p_idempotency_key text,
  p_lease_seconds integer default 300,
  p_metadata jsonb default '{}'::jsonb
) returns boolean
language sql
security definer
set search_path = ''
as $$
  select public.claim_notification_delivery_v2(
    p_channel, p_idempotency_key, p_lease_seconds, p_metadata
  )->>'status' = 'claimed';
$$;

revoke execute on function public.claim_notification_delivery(text, text, integer, jsonb) from public, anon, authenticated;
grant execute on function public.claim_notification_delivery(text, text, integer, jsonb) to service_role;
