import { ORDER_PAGE_SIZE, newestPage, pageWindow } from '@ecomsaas/api-client';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import {
  pageHref,
  Pagination,
  ShadcnBadge,
  ShadcnCard,
  ShadcnCardContent,
} from '@ecomsaas/ui/shadcn';
import { createClient } from '@/lib/supabase/server';
import { paymentLabel, ORDER_STATUS_CONFIG, formatMoney, formatDate } from '@/lib/order-utils';

type HistoryOrder = {
  id: string;
  reference_id: string;
  status: string;
  payment_status: string | null;
  payment_method: string | null;
  total_amount: number;
  total_currency: string;
  created_at: string;
  store_name: string | null;
};

interface PageProps {
  searchParams: Promise<{ offset?: string | string[] }>;
}

export default async function OrderHistoryPage({ searchParams }: PageProps) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login?next=/orders');

  const page = pageWindow((await searchParams).offset, ORDER_PAGE_SIZE);
  const query = supabase
    .from('orders')
    .select(
      'id, reference_id, status, payment_status:payment->>status, payment_method:payment->>method, total_amount, total_currency, created_at, store_name:buyer_store->>name'
    )
    .eq('user_id', user.id);

  const { items, hasMore } = await newestPage<HistoryOrder>(
    query,
    page,
    'Order history unavailable'
  );
  if (page.offset && !items.length) redirect('/orders');

  return (
    <section className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
      <div className="mb-6">
        <h1 className="font-display text-2xl font-bold text-foreground">My Orders</h1>
        <p className="mt-1 text-sm text-muted">View your order history and track your deliveries</p>
      </div>

      {items.length === 0 ? (
        <ShadcnCard>
          <ShadcnCardContent className="flex flex-col items-center justify-center py-16 text-center">
            <div className="mb-4 rounded-full bg-neutral-100 p-4">
              <svg
                className="h-8 w-8 text-neutral-400"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth="1.5"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M15.75 10.5V6a3.75 3.75 0 10-7.5 0v4.5m11.356-1.993l1.263 12c.07.665-.45 1.243-1.119 1.243H4.25a1.125 1.125 0 01-1.12-1.243l1.264-12A1.125 1.125 0 015.513 7.5h12.974c.576 0 1.059.435 1.119 1.007zM8.625 10.5a.375.375 0 11-.75 0 .375.375 0 01.75 0zm7.5 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z"
                />
              </svg>
            </div>
            <h3 className="text-lg font-semibold text-foreground">No orders yet</h3>
            <p className="mt-1 max-w-sm text-sm text-muted">
              When you place orders, they will appear here.
            </p>
            <Link href="/" className="mt-3 text-sm font-medium text-brand-600 underline">
              Browse the marketplace
            </Link>
          </ShadcnCardContent>
        </ShadcnCard>
      ) : (
        <div className="space-y-4">
          {items.map((order) => {
            const cfg = ORDER_STATUS_CONFIG[order.status];
            return (
              <Link
                key={order.id}
                href={pageHref(`/orders/${order.id}`, page.offset)}
                className="block"
              >
                <ShadcnCard className="transition-shadow hover:shadow-md">
                  <ShadcnCardContent className="flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
                    <div className="min-w-0 flex-1 basis-52 [overflow-wrap:anywhere]">
                      <div className="flex flex-wrap items-center gap-3">
                        <p className="font-medium text-foreground">{order.reference_id}</p>
                        <ShadcnBadge variant={cfg?.variant ?? 'secondary'}>
                          {cfg?.label ?? order.status}
                        </ShadcnBadge>
                        <span className="text-sm font-medium text-foreground">
                          {paymentLabel(order.payment_status, order.payment_method)}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-muted">
                        {order.store_name ?? 'Unknown Store'} &middot;{' '}
                        {formatDate(order.created_at)}
                      </p>
                    </div>
                    <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-3 text-right [overflow-wrap:anywhere] sm:block">
                      <p className="font-semibold text-foreground">
                        {formatMoney(order.total_amount, order.total_currency)}
                      </p>
                      {order.status === 'PLACED' &&
                        order.payment_method === 'STRIPE' &&
                        (order.payment_status === 'PENDING' ||
                          order.payment_status === 'CANCELLED') && (
                          <span className="text-sm font-medium text-brand-600 underline">
                            {order.payment_status === 'CANCELLED'
                              ? 'Review reservation'
                              : 'Review payment'}
                          </span>
                        )}
                      <svg
                        className="ml-auto mt-1 h-4 w-4 text-muted"
                        fill="none"
                        viewBox="0 0 24 24"
                        strokeWidth="1.5"
                        stroke="currentColor"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M8.25 4.5l7.5 7.5-7.5 7.5"
                        />
                      </svg>
                    </div>
                  </ShadcnCardContent>
                </ShadcnCard>
              </Link>
            );
          })}
        </div>
      )}
      <Pagination Link={Link} basePath="/orders" {...page} hasMore={hasMore} />
    </section>
  );
}
