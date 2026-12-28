-- Inclusive UTC dates. Two null dates keep the all-time dashboard available.
create function public.vendor_paid_revenue(p_store_id uuid, p_from date, p_to date)
returns table(currency text, amount text, previous_amount text)
language sql stable security definer set search_path = pg_catalog as $$
  with paid as (
    -- Reconciliation and webhooks can both record the same payment. Find the
    -- first matching receipt before filtering so a retry cannot move a sale.
    select o.total_currency, o.total_amount,
           (min(p.created_at) at time zone 'UTC')::date as paid_on
    from public.orders o
    join public.stores s on s.id = o.store_id
    join public.vendor_profiles v on v.id = s.vendor_profile_id
    join public.payments p on p.order_id = o.id and p.store_id = o.store_id
      and p.status = 'PAID' and p.provider = o.payment->>'provider'
      and p.provider_payment_id = o.payment->>'providerPaymentId'
      and p.currency = o.total_currency and p.amount = o.total_amount
    where o.store_id = p_store_id and v.user_id = auth.uid()
      and o.payment->>'status' = 'PAID'
      and o.status not in ('CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED')
    group by o.id
  )
  select total_currency::text,
         coalesce(sum(total_amount) filter (where p_from is null or paid_on >= p_from), 0)::text,
         coalesce(sum(total_amount) filter (where paid_on < p_from), 0)::text
  from paid
  where (p_from is null and p_to is null)
     or (p_from <= p_to and paid_on between p_from - (p_to - p_from + 1) and p_to)
  group by total_currency order by total_currency;
$$;
revoke all on function public.vendor_paid_revenue(uuid,date,date) from public, anon;
grant execute on function public.vendor_paid_revenue(uuid,date,date) to authenticated;

-- Keep the existing RPC contract for older dashboard versions.
create or replace function public.vendor_paid_totals(p_store_id uuid)
returns table(currency text, amount text)
language sql stable security invoker set search_path = pg_catalog as $$
  select r.currency, r.amount from public.vendor_paid_revenue(p_store_id, null, null) r;
$$;
