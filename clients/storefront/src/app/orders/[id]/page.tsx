import { OrderRecovery } from './order-recovery';
import { CartBoundary } from '@/lib/cart-provider';
import Link from 'next/link';
import { ORDER_PAGE_SIZE, pageWindow } from '@ecomsaas/api-client';

import {
  pageHref,
  ShadcnBadge,
  ShadcnCard,
  ShadcnCardContent,
  ShadcnCardHeader,
  ShadcnCardTitle,
  ShadcnSeparator,
} from '@ecomsaas/ui/shadcn';
import { customerOrder } from '@/lib/order-query';
import {
  paymentLabel,
  ORDER_STATUS_CONFIG,
  formatMoney,
  formatDateTime,
  formatAddress,
} from '@/lib/order-utils';
import { OrderTimeline } from './order-timeline';

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ offset?: string | string[] }>;
}

export default async function CustomerOrderDetailPage({ params, searchParams }: PageProps) {
  const { id } = await params;
  const { offset } = pageWindow((await searchParams).offset, ORDER_PAGE_SIZE);
  const { order, store, user } = await customerOrder(id);
  const items = (order.order_items ?? []) as Array<{
    id: string;
    product_name: string;
    variant_name: string | null;
    quantity: number;
    unit_price_amount: number;
    unit_price_currency: string;
    total_amount: number;
    total_currency: string;
  }>;

  const fulfillment = (order.fulfillment ?? {}) as {
    type?: string;
    recipientName?: string;
    trackingNumber?: string;
    carrier?: string;
    address?: {
      street?: string;
      city?: string;
      state?: string;
      zip?: string;
      country?: string;
    };
  };

  const payment = (order.payment ?? {}) as {
    method?: string;
    status?: string;
    provider?: string;
    providerPaymentId?: string;
  };
  const metadata = order.metadata as { paymentSetup?: string; fingerprint?: string } | null;
  const cancellation =
    order.status === 'PLACED' &&
    payment.provider === 'stripe' &&
    payment.providerPaymentId &&
    metadata?.paymentSetup === 'started' &&
    metadata.fingerprint &&
    (payment.status === 'PENDING' || payment.status === 'CANCELLED')
      ? {
          buyerId: user.id,
          snapshot: {
            paymentIntentId: payment.providerPaymentId,
            fingerprint: metadata.fingerprint,
            amount: String(order.total_amount),
            currency: order.total_currency,
          },
        }
      : undefined;
  const cfg = ORDER_STATUS_CONFIG[order.status];

  return (
    <section className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
      {/* Header */}
      <div className="mb-6">
        <Link
          href={pageHref('/orders', offset)}
          className="mb-2 inline-flex items-center text-sm text-muted hover:text-foreground"
        >
          <svg
            className="mr-1 h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth="1.5"
            stroke="currentColor"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
          </svg>
          Back to Orders
        </Link>
        <div className="flex flex-wrap items-center gap-3 [overflow-wrap:anywhere]">
          <h1 className="font-display text-2xl font-bold text-foreground">
            Order {order.reference_id}
          </h1>
          <ShadcnBadge variant={cfg?.variant ?? 'secondary'}>
            {cfg?.label ?? order.status}
          </ShadcnBadge>
          <span className="text-sm font-medium text-foreground">
            {paymentLabel(payment.status, payment.method)}
          </span>
        </div>
        <p className="mt-1 text-sm text-muted">
          Placed on {formatDateTime(order.created_at)} &middot; {store.name}
        </p>
        <a
          href="#order-progress"
          className="mt-2 inline-block text-sm font-medium text-brand-600 underline lg:hidden"
        >
          View order progress
        </a>
      </div>

      {payment.method === 'STRIPE' &&
        (payment.status === 'PAID' ||
          (payment.status === 'PENDING' && order.status === 'PLACED') ||
          cancellation ||
          (payment.status === 'CANCELLED' && order.status === 'CANCELLED')) && (
          <CartBoundary>
            <OrderRecovery
              key={[order.id, order.status, payment.status].join('/')}
              cancellation={cancellation}
              id={order.id}
              referenceId={order.reference_id}
              storeId={order.store_id}
              storeName={store.name}
              cancelled={order.status === 'CANCELLED' && payment.status === 'CANCELLED'}
              paid={payment.status === 'PAID'}
            />
          </CartBoundary>
        )}
      <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-3 [&>*]:min-w-0 [overflow-wrap:anywhere]">
        {/* Main content — 2 cols */}
        <div className="space-y-6 lg:col-span-2">
          {/* Order Items */}
          <ShadcnCard>
            <ShadcnCardHeader>
              <ShadcnCardTitle className="text-base">Items ({items.length})</ShadcnCardTitle>
            </ShadcnCardHeader>
            <ShadcnCardContent className="p-0">
              <div className="overflow-x-auto" role="region" aria-label="Order items" tabIndex={0}>
                <table className="w-full text-sm [&_td:not(:first-child)]:whitespace-nowrap [&_th]:[overflow-wrap:normal]">
                  <thead>
                    <tr className="border-b border-neutral-200 text-left text-muted">
                      <th className="px-2 sm:px-6 py-3 font-medium">Product</th>
                      <th className="px-2 sm:px-6 py-3 font-medium text-right">Qty</th>
                      <th className="px-2 sm:px-6 py-3 font-medium text-right">Unit Price</th>
                      <th className="px-2 sm:px-6 py-3 font-medium text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {items.map((item) => (
                      <tr key={item.id}>
                        <td className="px-2 sm:px-6 py-4">
                          <p className="font-medium text-foreground">{item.product_name}</p>
                          {item.variant_name && (
                            <p className="text-xs text-muted">{item.variant_name}</p>
                          )}
                        </td>
                        <td className="px-2 sm:px-6 py-4 text-right">{item.quantity}</td>
                        <td className="px-2 sm:px-6 py-4 text-right">
                          {formatMoney(item.unit_price_amount, item.unit_price_currency)}
                        </td>
                        <td className="px-2 sm:px-6 py-4 text-right font-medium text-foreground">
                          {formatMoney(item.total_amount, item.total_currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </ShadcnCardContent>
          </ShadcnCard>

          {/* Order Summary */}
          <ShadcnCard>
            <ShadcnCardHeader>
              <ShadcnCardTitle className="text-base">Order Summary</ShadcnCardTitle>
            </ShadcnCardHeader>
            <ShadcnCardContent>
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-muted">Subtotal</dt>
                  <dd className="text-foreground">
                    {formatMoney(order.subtotal_amount, order.subtotal_currency)}
                  </dd>
                </div>
                {order.tax_amount != null && (
                  <div className="flex justify-between">
                    <dt className="text-muted">Tax</dt>
                    <dd className="text-foreground">
                      {formatMoney(order.tax_amount, order.tax_currency)}
                    </dd>
                  </div>
                )}
                {order.discount_amount != null && (
                  <div className="flex justify-between">
                    <dt className="text-muted">Discount</dt>
                    <dd className="text-green-600">
                      -{formatMoney(order.discount_amount, order.discount_currency)}
                    </dd>
                  </div>
                )}
                {order.delivery_fee_amount != null && (
                  <div className="flex justify-between">
                    <dt className="text-muted">Delivery Fee</dt>
                    <dd className="text-foreground">
                      {formatMoney(order.delivery_fee_amount, order.delivery_fee_currency)}
                    </dd>
                  </div>
                )}
                <ShadcnSeparator />
                <div className="flex justify-between font-medium">
                  <dt className="text-foreground">Total</dt>
                  <dd className="text-foreground">
                    {formatMoney(order.total_amount, order.total_currency)}
                  </dd>
                </div>
              </dl>
            </ShadcnCardContent>
          </ShadcnCard>

          {/* Shipping / Fulfillment info */}
          {(fulfillment.trackingNumber ||
            fulfillment.carrier ||
            fulfillment.address ||
            order.status === 'IN_TRANSIT') && (
            <ShadcnCard>
              <ShadcnCardHeader>
                <ShadcnCardTitle className="text-base">Shipping</ShadcnCardTitle>
              </ShadcnCardHeader>
              <ShadcnCardContent>
                <dl className="space-y-2 text-sm">
                  {fulfillment.type && (
                    <div>
                      <dt className="text-muted">Type</dt>
                      <dd className="text-foreground">{fulfillment.type}</dd>
                    </div>
                  )}
                  {(fulfillment.trackingNumber || order.status === 'IN_TRANSIT') && (
                    <div>
                      <dt className="text-muted">Tracking number</dt>
                      <dd>
                        {fulfillment.trackingNumber ? (
                          <span className="font-mono">{fulfillment.trackingNumber}</span>
                        ) : (
                          'The store hasn’t provided a tracking number.'
                        )}
                      </dd>
                    </div>
                  )}
                  {fulfillment.carrier && (
                    <div>
                      <dt className="text-muted">Carrier</dt>
                      <dd className="text-foreground">{fulfillment.carrier}</dd>
                    </div>
                  )}
                  {fulfillment.address && (
                    <div>
                      <dt className="text-muted">Shipping Address</dt>
                      <dd className="text-foreground">
                        {fulfillment.recipientName && <div>{fulfillment.recipientName}</div>}
                        {formatAddress(fulfillment.address)}
                      </dd>
                    </div>
                  )}
                </dl>
              </ShadcnCardContent>
            </ShadcnCard>
          )}
        </div>

        {/* Sidebar — 1 col */}
        <div className="space-y-6">
          {/* Order Tracking Timeline */}
          <ShadcnCard>
            <ShadcnCardHeader>
              <ShadcnCardTitle id="order-progress" className="text-base">
                Order Tracking
              </ShadcnCardTitle>
            </ShadcnCardHeader>
            <ShadcnCardContent>
              <OrderTimeline
                currentStatus={order.status}
                createdAt={order.created_at}
                updatedAt={order.updated_at}
              />
            </ShadcnCardContent>
          </ShadcnCard>

          {/* Store Info */}
          <ShadcnCard>
            <ShadcnCardHeader>
              <ShadcnCardTitle className="text-base">Store</ShadcnCardTitle>
            </ShadcnCardHeader>
            <ShadcnCardContent>
              <dl className="space-y-2 text-sm">
                <div>
                  <dt className="text-muted">Name</dt>
                  <dd className="text-foreground">{store.name}</dd>
                </div>
                {store.email && (
                  <div>
                    <dt className="text-muted">Email</dt>
                    <dd className="text-foreground">{store.email}</dd>
                  </div>
                )}
              </dl>
            </ShadcnCardContent>
          </ShadcnCard>

          {/* Actions */}
          <ShadcnCard>
            <ShadcnCardContent className="p-5">
              <Link
                href={pageHref(`/orders/${order.id}/invoice`, offset)}
                className="block rounded-md border border-border px-3 py-2 text-center text-sm font-medium hover:bg-neutral-50"
              >
                View printable invoice
              </Link>
            </ShadcnCardContent>
          </ShadcnCard>
        </div>
      </div>
    </section>
  );
}
