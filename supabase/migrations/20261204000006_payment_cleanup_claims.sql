-- Historical clients could supply arbitrary metadata. Only fresh placements
-- through the versioned backend contract can attest that setup never began.
create table public.orders_without_payment_setup (
  order_id uuid primary key references public.orders(id) on delete cascade
);
create table public.stale_payment_cancellations (
  order_id uuid primary key references public.orders(id) on delete cascade
);
revoke all on public.orders_without_payment_setup, public.stale_payment_cancellations from public, anon, authenticated;
grant select, insert, delete on public.orders_without_payment_setup, public.stale_payment_cancellations to service_role;
alter table public.orders_without_payment_setup enable row level security;
alter table public.stale_payment_cancellations enable row level security;

create function public.place_order_atomic_v2(p_order jsonb, p_items jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  placement_id uuid := (p_order->>'id')::uuid;
  is_new boolean;
  placed jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(placement_id::text, 0));
  is_new := not exists (select 1 from public.orders where id = placement_id);
  placed := public.place_order_atomic(p_order, p_items);
  if is_new and p_order->'metadata'->>'paymentSetup' = 'not_started' then
    insert into public.orders_without_payment_setup values (placement_id);
  end if;
  return placed;
end;
$$;
revoke all on function public.place_order_atomic_v2(jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.place_order_atomic_v2(jsonb,jsonb) to service_role;

-- Both vendor updates and this claim acquire the order row lock. Once the
-- provider call may have started, only confirmed payment or cleanup may win.
create function public.claim_stale_payment_cancellation(p_order_id uuid, p_payment_status text, p_provider_payment_id text)
returns boolean language plpgsql set search_path = public as $$
begin
  perform 1 from public.orders where id = p_order_id and status = 'PLACED'
    and payment->>'status' = p_payment_status and p_payment_status in ('PENDING','INITIATED','FAILED','PROCESSING','CANCELLED')
    and payment->>'provider' = 'stripe' and payment->>'providerPaymentId' = p_provider_payment_id for update;
  if not found then return false; end if;
  insert into public.stale_payment_cancellations values (p_order_id) on conflict do nothing;
  return true;
end;
$$;
revoke all on function public.claim_stale_payment_cancellation(uuid,text,text) from public, anon, authenticated;
grant execute on function public.claim_stale_payment_cancellation(uuid,text,text) to service_role;

create function public.guard_claimed_payment() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if exists (select 1 from public.stale_payment_cancellations where order_id = old.id) then
    if new.payment->>'providerPaymentId' is distinct from old.payment->>'providerPaymentId'
       or new.payment->>'provider' is distinct from old.payment->>'provider' then
      raise exception 'Payment cancellation pending' using errcode = '40001';
    end if;
    if current_setting('role',true) not in ('anon','authenticated')
       and new.payment->>'status' = 'PAID' then
      delete from public.stale_payment_cancellations where order_id = old.id;
    elsif new.status is distinct from old.status then
      raise exception 'Payment cancellation pending' using errcode = '40001';
    end if;
  end if;
  return new;
end;
$$;
create trigger orders_guard_claimed_payment before update on public.orders
for each row execute function public.guard_claimed_payment();

create or replace function public.cancel_stale_order_safely(
  p_order_id uuid,
  p_expected_status text,
  p_expected_payment_status text,
  p_expected_provider_payment_id text
) returns void
language plpgsql
set search_path = public
as $$
declare
  current_order public.orders%rowtype;
  reserved_items jsonb;
begin
  select * into current_order from public.orders where id = p_order_id for update;
  if not found
     or current_order.status::text <> 'PLACED'
     or current_order.status::text is distinct from p_expected_status
     or current_order.payment->>'status' is distinct from p_expected_payment_status
     or current_order.payment->>'providerPaymentId' is distinct from p_expected_provider_payment_id
     or current_order.payment->>'status' not in ('PENDING', 'INITIATED', 'PROCESSING', 'FAILED', 'CANCELLED') then
    raise exception 'Stale cancellation concurrency conflict' using errcode = '40001';
  end if;
  if p_expected_provider_payment_id is null and (
    current_order.payment->>'status' = 'PROCESSING'
    or current_order.metadata->>'paymentSetup' = 'started'
    or not exists (select 1 from public.orders_without_payment_setup where order_id = p_order_id)
  ) then
    raise exception 'Unresolved payment setup requires manual review' using errcode = '40001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('product_id', product_id, 'quantity', quantity)), '[]'::jsonb)
  into reserved_items from public.order_items where order_id = current_order.id;

  delete from public.stale_payment_cancellations where order_id = p_order_id;
  update public.orders set
    status = 'CANCELLED',
    payment = current_order.payment || jsonb_build_object('status', 'CANCELLED'),
    updated_at = now()
  where id = current_order.id;
  perform public.release_stock_batch(reserved_items);
end;
$$;

revoke execute on function public.cancel_stale_order_safely(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.cancel_stale_order_safely(uuid, text, text, text) to service_role;
