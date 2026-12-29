import { redirect } from 'next/navigation';
import { newestPage } from '@ecomsaas/api-client';
import { ListCell } from '@/components/list-cell';
import Link from 'next/link';
import {
  pageHref,
  Pagination,
  ShadcnBadge,
  ShadcnCard,
  ShadcnCardContent,
  ShadcnCardHeader,
  ShadcnCardTitle,
} from '@ecomsaas/ui/shadcn';
import { createClient } from '@/lib/supabase/server';
import { requireStoreId } from '@/lib/auth';
import { StatusFilter } from './status-filter';
import {
  orderListState,
  type OrderSearchParams,
  paymentLabel,
  ORDER_STATUS_CONFIG,
  formatMoney,
  formatDate,
} from './order-utils';

type HistoryOrder = {
  id: string;
  reference_id: string;
  status: string;
  recipient: string | null;
  payment_status: string | null;
  payment_method: string | null;
  total_amount: number;
  total_currency: string;
  created_at: string;
};

interface PageProps {
  searchParams: Promise<OrderSearchParams>;
}

export default async function OrdersPage({ searchParams }: PageProps) {
  const storeId = await requireStoreId();
  const supabase = await createClient();
  const { page, filters } = orderListState(await searchParams);
  const status = filters?.status;

  let query = supabase
    .from('orders')
    .select(
      'id, reference_id, status, payment_status:payment->>status, payment_method:payment->>method, total_amount, total_currency, created_at, recipient:fulfillment->>recipientName'
    )
    .eq('store_id', storeId);

  if (status) {
    query = query.eq('status', status);
  }

  const { items, hasMore } = await newestPage<HistoryOrder>(
    query,
    page,
    'Order history unavailable'
  );
  if (page.offset && !items.length) {
    redirect(pageHref('/dashboard/orders', 0, filters));
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-gray-900">Orders</h1>
          <p className="text-sm text-gray-500">Manage and fulfill customer orders</p>
        </div>
      </div>

      <StatusFilter currentStatus={status} />

      {items.length === 0 ? (
        <ShadcnCard>
          <ShadcnCardContent className="flex flex-col items-center justify-center py-16 text-center">
            <div className="mb-4 rounded-full bg-gray-100 p-4">
              <svg
                className="h-8 w-8 text-gray-400"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth="1.5"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 002.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 00-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 00.75-.75 2.25 2.25 0 00-.1-.664m-5.8 0A2.251 2.251 0 0113.5 2.25H15a2.25 2.25 0 012.15 1.586m-5.8 0c-.376.023-.75.05-1.124.08C9.095 4.01 8.25 4.973 8.25 6.108V8.25m0 0H4.875c-.621 0-1.125.504-1.125 1.125v11.25c0 .621.504 1.125 1.125 1.125h9.75c.621 0 1.125-.504 1.125-1.125V9.375c0-.621-.504-1.125-1.125-1.125H8.25z"
                />
              </svg>
            </div>
            <h3 className="text-lg font-semibold text-gray-900">
              {status ? 'No matching orders' : 'No orders yet'}
            </h3>
            <p className="mt-1 max-w-sm text-sm text-gray-500">
              {status
                ? 'Try a different status or view all orders.'
                : 'When customers place orders at your store, they will appear here.'}
            </p>
            {status && (
              <Link
                href="/dashboard/orders"
                className="mt-3 text-sm font-medium text-brand-600 underline"
              >
                Clear filter
              </Link>
            )}
          </ShadcnCardContent>
        </ShadcnCard>
      ) : (
        <ShadcnCard>
          <ShadcnCardHeader>
            <ShadcnCardTitle className="text-base">
              Orders {page.offset + 1}–{page.offset + items.length}
            </ShadcnCardTitle>
          </ShadcnCardHeader>
          <ShadcnCardContent className="p-0">
            <div className="overflow-x-auto" role="region" aria-label="Orders" tabIndex={0}>
              <table className="w-full text-sm max-sm:block">
                <thead className="max-sm:sr-only">
                  <tr className="border-b border-gray-200 text-left text-gray-500">
                    <th className="px-6 py-3 font-medium">Order</th>
                    <th className="px-6 py-3 font-medium">Recipient</th>
                    <th className="px-6 py-3 font-medium">Fulfillment</th>
                    <th className="px-6 py-3 font-medium">Payment</th>
                    <th className="px-6 py-3 font-medium">Total</th>
                    <th className="px-6 py-3 font-medium">Date</th>
                    <th className="px-6 py-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 max-sm:block">
                  {items.map((order) => (
                    <tr
                      key={order.id}
                      className="hover:bg-gray-50 max-sm:grid max-sm:grid-cols-1 max-sm:gap-2 max-sm:p-4"
                    >
                      <ListCell label="Order">
                        <p className="font-medium text-gray-900">{order.reference_id}</p>
                      </ListCell>
                      <ListCell label="Recipient" className="text-gray-700">
                        {order.recipient || 'Not recorded'}
                      </ListCell>
                      <ListCell label="Fulfillment">
                        <ShadcnBadge
                          variant={ORDER_STATUS_CONFIG[order.status]?.variant ?? 'secondary'}
                        >
                          {ORDER_STATUS_CONFIG[order.status]?.label ?? order.status}
                        </ShadcnBadge>
                      </ListCell>
                      <ListCell label="Payment" className="text-gray-700">
                        {paymentLabel(order.payment_status, order.payment_method)}
                      </ListCell>
                      <ListCell label="Total" className="text-gray-700">
                        {formatMoney(order.total_amount, order.total_currency)}
                      </ListCell>
                      <ListCell label="Date" className="text-gray-500">
                        {formatDate(order.created_at)}
                      </ListCell>
                      <ListCell className="text-right">
                        <Link
                          href={pageHref(`/dashboard/orders/${order.id}`, page.offset, filters)}
                          aria-label={`View order ${order.reference_id}`}
                          className="inline-block py-2 text-sm font-medium text-brand-600 hover:text-brand-700"
                        >
                          View
                        </Link>
                      </ListCell>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </ShadcnCardContent>
        </ShadcnCard>
      )}
      <Pagination
        Link={Link}
        basePath="/dashboard/orders"
        filters={filters}
        {...page}
        hasMore={hasMore}
      />
    </div>
  );
}
