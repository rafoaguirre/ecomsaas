create or replace function public.place_order_atomic(p_order jsonb, p_items jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_order_id uuid := (p_order->>'id')::uuid;
  v_reference text;
  v_stock_items jsonb;
  v_existing public.orders%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended(v_order_id::text, 0));
  select * into v_existing from public.orders where id = v_order_id;
  if found then
    if v_existing.store_id is distinct from (p_order->>'store_id')::uuid
       or v_existing.user_id is distinct from (p_order->>'user_id')::uuid then
      raise exception 'Placement identity conflict' using errcode = '40001';
    end if;
  else
    if p_order->>'status' is distinct from 'PLACED'
       or p_order->'payment'->>'status' is distinct from 'PENDING'
       or jsonb_typeof(p_items) is distinct from 'array'
       or jsonb_array_length(p_items) = 0 then
      raise exception 'Invalid new order placement' using errcode = '22023';
    end if;
    -- A store can close after the application read but before the reservation.
    perform 1 from public.stores where id=(p_order->>'store_id')::uuid and is_active for share;
    if not found then
      raise exception 'Store is no longer active' using errcode='40001';
    end if;
    perform 1 from public.products
      where id in (select (item->>'product_id')::uuid from jsonb_array_elements(p_items) item)
      order by id for update;
    -- Eligibility and price must still match after acquiring all cart locks.
    if exists (
      select from jsonb_array_elements(p_items) item
      left join public.products p on p.id=(item->>'product_id')::uuid
      where p.is_active is not true or p.store_id is distinct from (p_order->>'store_id')::uuid
         or p.availability is distinct from 'AVAILABLE' or item->>'variant_id' is not null
         or p.price_amount is distinct from (item->>'unit_price_amount')::bigint
         or p.price_currency is distinct from item->>'unit_price_currency'
    ) then
      raise exception 'Catalog changed. Refresh your cart.' using errcode='40001';
    end if;
    select jsonb_agg(jsonb_build_object('product_id', item->>'product_id', 'quantity', item->'quantity'))
      into v_stock_items from jsonb_array_elements(p_items) item;
    perform public.reserve_stock_batch(v_stock_items);
    v_reference := public.next_order_reference((p_order->>'store_id')::uuid);
    perform public.save_order_atomic(
      p_order || jsonb_build_object('reference_id', v_reference), p_items, null
    );
    insert into public.order_inventory_reservations (order_id, product_id, reserved_quantity)
      select v_order_id, p.id,
        case when (p.inventory->>'trackQuantity')::boolean then sum(i.quantity) else 0 end
      from public.order_items i join public.products p on p.id = i.product_id
      where i.order_id = v_order_id group by p.id;
  end if;
  return (
    select to_jsonb(o) || jsonb_build_object('order_items',
      coalesce((select jsonb_agg(to_jsonb(i)) from public.order_items i where i.order_id = o.id), '[]'::jsonb))
    from public.orders o where o.id = v_order_id
  );
end;
$$;


-- Payment transitions belong to the verified receipt and cancellation commands.
drop policy if exists "Vendors can update store orders" on public.orders;
revoke update on public.orders from authenticated, anon;
create function public.enforce_fulfillment() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  if new.status is not distinct from old.status then return new; end if;
  if old.status in ('PARTIALLY_REFUNDED','REFUNDED','CANCELLED') then
    raise exception 'Payment-aware command required' using errcode='40001';
  end if;
  if new.status = 'CANCELLED' and old.status='PLACED' and new.payment->>'status'='CANCELLED'
     and old.payment->>'status' in ('PENDING','INITIATED','PROCESSING','FAILED','CANCELLED')
     and current_setting('role',true) not in ('authenticated','anon') then return new; end if;
  if new.status in ('REFUNDED','PARTIALLY_REFUNDED','CANCELLED')
     or not coalesce(
       (new.payment->>'status'='PAID' and exists (
         select from public.payments p where p.order_id=new.id and p.store_id=new.store_id
           and p.provider=new.payment->>'provider' and p.provider_payment_id=new.payment->>'providerPaymentId'
           and p.status='PAID' and p.amount=new.total_amount and p.currency=new.total_currency
       )) or (new.payment->>'method'='CASH' and new.payment->>'status'='PENDING'),false)
  then raise exception 'Payment-aware command required' using errcode='40001'; end if;
  return new;
end;
$$;
create trigger orders_validate_fulfillment before update of status on public.orders
 for each row execute function public.enforce_fulfillment();

-- One critical section for intent linkage and creation of the attempt ledger entry.
create function public.attach_checkout_intent(p_order_id uuid,p_user_id uuid,p_provider text,p_intent text)
returns void language plpgsql set search_path=public as $$
declare o public.orders%rowtype;
begin
 select * into strict o from public.orders where id=p_order_id and user_id=p_user_id for update;
 if o.status <> 'PLACED' or o.metadata->>'paymentSetup' is distinct from 'started'
   or o.payment->>'method' is distinct from 'STRIPE' or p_provider is distinct from 'stripe'
   or nullif(p_intent,'') is null or o.payment->>'status' is distinct from 'PENDING'
   or exists(select from public.stale_payment_cancellations where order_id=o.id)
 then raise exception 'Checkout no longer payable' using errcode='40001'; end if;
 if o.payment->>'providerPaymentId' is not null then
   if o.payment->>'providerPaymentId'=p_intent and o.payment->>'provider'=p_provider then return; end if;
   raise exception 'Conflicting payment intent' using errcode='40001';
 end if;
 update public.orders set payment=payment||jsonb_build_object('provider',p_provider,'providerPaymentId',p_intent), updated_at=now() where id=o.id;
 insert into public.payments(order_id,store_id,provider,provider_payment_id,method,status,amount,currency)
 values(o.id,o.store_id,p_provider,p_intent,'STRIPE','INITIATED',o.total_amount,o.total_currency);
end;
$$;
revoke all on function public.attach_checkout_intent(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.attach_checkout_intent(uuid,uuid,text,text) to service_role;

-- Commit the notification intent with the order. A placement is an acknowledgment.
create table public.order_email_outbox(
 event_id bigint generated always as identity primary key,
 order_id uuid not null references public.orders(id) on delete cascade,
 previous_status text not null, new_status text not null,
 next_delivery timestamptz not null default now()
);
alter table public.order_email_outbox enable row level security;
revoke all on public.order_email_outbox from public,anon,authenticated;
grant select,insert,update,delete on public.order_email_outbox to service_role;
create index order_email_delivery_due on public.order_email_outbox(next_delivery,event_id);
create function public.queue_order_email() returns trigger language plpgsql set search_path=public as $$
begin
 if tg_op='INSERT' or old.status is distinct from new.status then
 insert into public.order_email_outbox(order_id,previous_status,new_status)
 values(new.id,coalesce(old.status::text,'NEW'),new.status::text);
 end if;
 return new;
end;
$$;
create trigger order_email_after_change after insert or update of status on public.orders
 for each row execute function public.queue_order_email();

-- Requeue after a lost dispatch. The existing delivery lease fences duplicate jobs.
create function public.claim_order_emails() returns table(
 "idempotencyKey" text,"customerEmail" text,"customerName" text,"orderRef" text,
 "previousStatus" text,"newStatus" text)
language plpgsql security definer set search_path=pg_catalog as $$
begin
 delete from public.order_email_outbox e using public.notification_deliveries d
 where d.channel='email.order-status-update' and d.idempotency_key='order-event-'||e.event_id and d.status='sent';
 return query with due as (
  select e.event_id from public.order_email_outbox e
  where e.next_delivery<=now() and not exists (
    select from public.order_email_outbox older where older.order_id=e.order_id and older.event_id<e.event_id)
  order by e.next_delivery,e.event_id limit 50 for update skip locked
 ), claimed as (
  update public.order_email_outbox e set next_delivery=now()+interval '6 minutes'
  from due where due.event_id=e.event_id returning e.*
 )
 select 'order-event-'||c.event_id,u.email::text,p.full_name::text,o.reference_id::text,c.previous_status,c.new_status
 from claimed c join public.orders o on o.id=c.order_id join public.profiles p on p.id=o.user_id
 join auth.users u on u.id=p.id where u.email is not null;
end;
$$;
revoke all on function public.claim_order_emails() from public,anon,authenticated;
grant execute on function public.claim_order_emails() to service_role;

create index order_email_delivery_order on public.order_email_outbox(order_id,event_id);

-- Count an order once even if reconciliation and a webhook both wrote receipts.
-- Refunds are excluded from this metric until a refund ledger exists.
create function public.vendor_paid_totals(p_store_id uuid)
returns table(currency text, amount text) language sql stable security definer set search_path=pg_catalog as $$
 select o.total_currency::text, sum(o.total_amount)::text
 from public.orders o join public.stores s on s.id=o.store_id
 join public.vendor_profiles v on v.id=s.vendor_profile_id
 where o.store_id=p_store_id and v.user_id=auth.uid()
 and o.payment->>'status'='PAID' and o.status not in ('CANCELLED','REFUNDED','PARTIALLY_REFUNDED')
 and exists(select from public.payments p where p.order_id=o.id and p.store_id=o.store_id
   and p.status='PAID' and p.provider=o.payment->>'provider'
   and p.provider_payment_id=o.payment->>'providerPaymentId'
   and p.currency=o.total_currency and p.amount=o.total_amount)
 group by o.total_currency order by o.total_currency;
$$;
revoke all on function public.vendor_paid_totals(uuid) from public,anon;
grant execute on function public.vendor_paid_totals(uuid) to authenticated;

-- Keep the previous probe for older binaries during rollout.
create function public.backend_ready_20261213() returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select public.backend_ready_20261212()
 and to_regclass('public.order_email_outbox') is not null
 and exists (select 1 from pg_trigger where tgrelid='public.orders'::regclass
     and tgname='orders_validate_fulfillment' and tgenabled in ('O','A'))
 and exists (select 1 from pg_trigger where tgrelid='public.orders'::regclass
     and tgname='order_email_after_change' and tgenabled in ('O','A'))
 and has_function_privilege(current_user,to_regprocedure('public.claim_order_emails()'),'EXECUTE')
 and has_function_privilege(current_user,to_regprocedure('public.attach_checkout_intent(uuid,uuid,text,text)'),'EXECUTE');
$$;
revoke all on function public.backend_ready_20261213() from public,anon,authenticated;
grant execute on function public.backend_ready_20261213() to service_role;
