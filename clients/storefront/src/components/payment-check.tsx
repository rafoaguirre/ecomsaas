'use client';
import Link from 'next/link';
import { useState, useEffect } from 'react';
import { ShadcnButton } from '@ecomsaas/ui/shadcn';
import { useCartApi, useCartStore } from '@/lib/cart-provider';
import type { PaymentIssue } from '@/lib/payment-approval';
import { verifyPurchase, type Verification, type Receipt } from '@/lib/checkout';

export function OrderSummary({
  orders,
  deferred,
  onRemaining,
}: {
  orders: Receipt[];
  deferred?: boolean;
  onRemaining?: () => void;
}) {
  const remaining = useCartStore((s) => s.items.length > 0);
  return (
    <section className="mx-auto max-w-3xl space-y-5 px-4 py-20 text-center">
      <h1 className="font-display text-2xl font-bold text-foreground">Order Confirmed!</h1>
      <p>Your payment has been verified.</p>
      <ul>
        {orders.map((o) => (
          <li key={o.id}>
            <Link
              className="font-semibold text-brand-600 underline"
              href={'/orders/' + encodeURIComponent(o.id)}
            >
              {o.storeName && <>{o.storeName} · </>}
              {o.referenceId}
            </Link>
          </li>
        ))}
      </ul>
      {remaining ? (
        <>
          <p>
            Other items remain in your cart. {deferred && 'Wait a minute before continuing.'} Review
            shipping for existing reservations in{' '}
            <Link className="underline" href="/orders">
              My Orders
            </Link>
            .
          </p>
          {onRemaining ? (
            <ShadcnButton variant="primary" onClick={onRemaining}>
              Review remaining items
            </ShadcnButton>
          ) : (
            <Link className="underline" href="/checkout">
              Review remaining items
            </Link>
          )}
        </>
      ) : (
        <Link className="inline-block rounded-lg bg-brand-600 px-5 py-3 text-white" href="/">
          Continue shopping
        </Link>
      )}
    </section>
  );
}

const messages = {
  pending: 'We’re waiting for payment confirmation. Please don’t pay again.',
  unavailable: 'We couldn’t retrieve your order status. Check again before making another payment.',
  unlinked: 'This browser cannot verify this return. Check My Orders before paying again.',
  signIn: 'Sign in to the original account to check your orders.',
  review: 'This payment needs review. Check My Orders and contact support before paying again.',
  failed: 'Payment failed. Check My Orders before retrying.',
  cancelled: 'Payment was cancelled. Check My Orders before retrying.',
};
const guidance: Record<PaymentIssue, string> = {
  busy: 'Another payment may be in progress. Check the order status now or reopen it in two minutes.',
  stale:
    'Your cart or payment may have changed. We closed this form without submitting a payment. Check the order status before continuing.',
  uncertain:
    'The payment connection was interrupted. Check the status before trying another payment.',
  throttled: 'We couldn’t check this order yet. No payment was submitted from this form.',
};
export function PaymentCheck({
  intent,
  issue,
  alreadyPaid = false,
  expectedOrderId,
  onPaid,
}: {
  intent: string | null;
  issue?: PaymentIssue;
  alreadyPaid?: boolean;
  expectedOrderId?: string;
  onPaid?: (receipt: Receipt) => void;
}) {
  const cart = useCartApi();
  const [run, setRun] = useState(issue ? 0 : 1);
  const [result, setResult] = useState<Verification | undefined>(
    issue ? { kind: 'unavailable' } : undefined
  );
  const [waiting, setWaiting] = useState(issue === 'throttled');
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setWaiting(false), 60000);
    return () => clearTimeout(timer);
  }, [waiting]);
  useEffect(() => {
    if (!run) return;
    const controller = new AbortController();
    void verifyPurchase(cart, intent, controller.signal, expectedOrderId).then((value) => {
      if (controller.signal.aborted || !cart.isActive() || value.kind === 'aborted') return;
      if (value.kind === 'paid' && onPaid) {
        onPaid(value.order);
        return;
      }
      if (value.kind === 'unavailable' && value.throttled) {
        setWaiting(true);
      }
      setResult(value);
    });
    return () => controller.abort();
  }, [cart, intent, run, onPaid, expectedOrderId]);
  if (!result || result.kind === 'aborted')
    return (
      <p role="status" className="p-10 text-center">
        Confirming your payment…
      </p>
    );
  if (result.kind === 'paid') return <OrderSummary orders={[result.order]} />;
  return (
    <section className="mx-auto max-w-xl space-y-5 px-4 py-16 text-center">
      <h1 className="font-display text-2xl font-bold">Payment status</h1>
      <p role="status">
        {alreadyPaid && result.kind === 'unavailable'
          ? 'Your order is paid. We couldn’t update this cart yet. Check again to finish without another payment.'
          : !run && issue
            ? guidance[issue]
            : messages[result.kind]}
      </p>
      {waiting && <p>Please wait a minute before checking again.</p>}
      <div className="flex flex-wrap items-center justify-center gap-5">
        {(result.kind === 'pending' || result.kind === 'unavailable') && (
          <ShadcnButton
            disabled={waiting}
            variant="primary"
            onClick={() => {
              setResult(undefined);
              setRun((n) => n + 1);
            }}
          >
            Check again
          </ShadcnButton>
        )}
        {result.kind === 'pending' ? (
          <Link className="underline" href={'/orders/' + encodeURIComponent(result.order.id)}>
            View order {result.order.storeName && <>{result.order.storeName} · </>}
            {result.order.referenceId}
          </Link>
        ) : result.kind === 'signIn' ? (
          <Link className="underline" href="/login?next=/orders">
            Sign in to view orders
          </Link>
        ) : (
          <Link className="underline" href="/orders">
            My Orders
          </Link>
        )}
      </div>
    </section>
  );
}
