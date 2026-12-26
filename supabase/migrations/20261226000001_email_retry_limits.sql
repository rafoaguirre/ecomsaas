-- Count new leases, including recovery from a crash. Existing payloads, holds,
-- active leases and sent receipts stay intact. Older clients fail closed on "held".
alter table public.notification_deliveries
  add column email_attempts smallint not null default 0 check (email_attempts between 0 and 3),
  add column email_suspended boolean not null default false;
alter table public.order_email_outbox
  add column dispatch_attempts smallint not null default 0 check (dispatch_attempts between 0 and 3);

create or replace function public.claim_notification_delivery_v2(
  p_channel text,
  p_idempotency_key text,
  p_lease_seconds integer default 300,
  p_metadata jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_delivery public.notification_deliveries%rowtype;
  v_lease integer := greatest(coalesce(p_lease_seconds, 300), 1);
  v_email boolean := p_channel in ('email.order-confirmation', 'email.order-status-update');
begin
  insert into public.notification_deliveries as d (
    channel, idempotency_key, status, metadata, claimed_at, claim_token, email_attempts
  ) values (
    p_channel, p_idempotency_key, 'pending', coalesce(p_metadata, '{}'::jsonb), now(),
    gen_random_uuid(), case when v_email then 1 else 0 end
  )
  on conflict (channel, idempotency_key) do update
    set status = 'pending',
        metadata = d.metadata || excluded.metadata,
        claimed_at = now(),
        claim_token = excluded.claim_token,
        delivered_at = null,
        last_error = null,
        email_attempts = d.email_attempts + excluded.email_attempts
    where (not v_email or (not d.email_suspended and d.email_attempts < 3))
      and (d.status = 'failed'
           or (d.status = 'pending' and d.claimed_at <= now() - make_interval(secs => v_lease)))
  returning * into v_delivery;

  if found then
    return jsonb_build_object('status', 'claimed', 'leaseToken', v_delivery.claim_token);
  end if;

  select * into strict v_delivery from public.notification_deliveries
    where channel = p_channel and idempotency_key = p_idempotency_key for update;
  if v_delivery.status = 'sent' then
    return jsonb_build_object('status', 'already_sent');
  end if;
  if v_email and (v_delivery.email_suspended or v_delivery.email_attempts >= 3)
     and (v_delivery.status = 'failed' or v_delivery.claimed_at <= now() - make_interval(secs => v_lease)) then
    return jsonb_build_object('status', 'held');
  end if;
  return jsonb_build_object('status', 'busy', 'retryAfterSeconds',
    greatest(1, ceil(extract(epoch from v_delivery.claimed_at + make_interval(secs => v_lease) - now()))));
end;
$$;

-- Bound lost dispatches independently. Leave a held event at the head of its
-- order so later status messages cannot overtake it. Other orders can proceed.
create or replace function public.claim_order_emails() returns table(
  "idempotencyKey" text,"customerEmail" text,"customerName" text,"orderRef" text,
  "previousStatus" text,"newStatus" text)
language plpgsql security definer set search_path=pg_catalog as $$
begin
  delete from public.order_email_outbox e using public.notification_deliveries d
    where d.channel='email.order-status-update' and d.idempotency_key='order-event-'||e.event_id and d.status='sent';
  return query with due as (
    select e.event_id from public.order_email_outbox e
    where e.next_delivery<=now() and e.dispatch_attempts < 3
      and not exists (
        select from public.notification_deliveries d
        where d.channel='email.order-status-update' and d.idempotency_key='order-event-'||e.event_id
          and (d.email_suspended or d.email_attempts >= 3 or d.status='sent'
            or (d.status='pending' and d.claimed_at > now()-interval '5 minutes')))
      and not exists (
        select from public.order_email_outbox older where older.order_id=e.order_id and older.event_id<e.event_id)
    order by e.next_delivery,e.event_id limit 50 for update skip locked
  ), claimed as (
    update public.order_email_outbox e
      set next_delivery=now()+interval '6 minutes', dispatch_attempts=e.dispatch_attempts+1
    from due where due.event_id=e.event_id returning e.*
  )
  select 'order-event-'||c.event_id,u.email::text,p.full_name::text,o.reference_id::text,c.previous_status,c.new_status
    from claimed c join public.orders o on o.id=c.order_id join public.profiles p on p.id=o.user_id
    join auth.users u on u.id=p.id where u.email is not null;
end;
$$;

create function public.backend_ready_20261226() returns boolean
language sql stable security invoker set search_path = pg_catalog as $$
  select public.backend_ready_20261225()
    and has_column_privilege(current_user,'public.notification_deliveries','email_suspended','UPDATE')
    and has_column_privilege(current_user,'public.notification_deliveries','email_attempts','SELECT')
    and has_column_privilege(current_user,'public.order_email_outbox','dispatch_attempts','SELECT');
$$;
revoke all on function public.backend_ready_20261226(), public.claim_order_emails(),
  public.claim_notification_delivery_v2(text,text,integer,jsonb) from public,anon,authenticated;
grant execute on function public.backend_ready_20261226(), public.claim_order_emails(),
  public.claim_notification_delivery_v2(text,text,integer,jsonb) to service_role;
