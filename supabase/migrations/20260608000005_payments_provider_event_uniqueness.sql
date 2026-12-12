-- Prevent duplicate payment rows for the same provider webhook event.
-- This keeps webhook replay behavior idempotent even if higher layers retry.

with duplicate_events as (
  select
    ctid,
    row_number() over (
      partition by provider, provider_event_id
      order by created_at asc, id asc
    ) as rn
  from public.payments
  where provider_event_id is not null
)
delete from public.payments as payments
using duplicate_events
where payments.ctid = duplicate_events.ctid
  and duplicate_events.rn > 1;

create unique index if not exists payments_provider_event_id_idx
  on public.payments (provider, provider_event_id)
  where provider_event_id is not null;
