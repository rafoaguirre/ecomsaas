-- Forward repair for environments that applied the earlier JSON-returning RPC.
-- Fresh environments already have both contracts from the corrected migration.
do $$
begin
  if exists (
    select 1 from pg_proc
    where oid = to_regprocedure('public.claim_notification_delivery(text,text,integer,jsonb)')
      and prorettype = 'jsonb'::regtype
  ) then
    if to_regprocedure('public.claim_notification_delivery_v2(text,text,integer,jsonb)') is null then
      alter function public.claim_notification_delivery(text,text,integer,jsonb)
        rename to claim_notification_delivery_v2;
    else
      drop function public.claim_notification_delivery(text,text,integer,jsonb);
    end if;
  end if;
end;
$$;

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

revoke execute on function public.claim_notification_delivery(text,text,integer,jsonb) from public, anon, authenticated;
grant execute on function public.claim_notification_delivery(text,text,integer,jsonb) to service_role;
revoke execute on function public.claim_notification_delivery_v2(text,text,integer,jsonb) from public, anon, authenticated;
grant execute on function public.claim_notification_delivery_v2(text,text,integer,jsonb) to service_role;
