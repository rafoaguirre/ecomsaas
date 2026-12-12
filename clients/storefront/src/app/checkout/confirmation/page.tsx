'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { ShadcnButton } from '@ecomsaas/ui/shadcn';
import { PaymentOutcomeError, verifyPurchase } from '@/lib/checkout';

function ConfirmationContent() {
  const searchParams = useSearchParams();

  const [status, setStatus] = useState<'loading' | 'success' | 'error'>('loading');

  const [message, setMessage] = useState(
    'Check your orders before retrying. Unverified items remain in your cart.'
  );
  const paymentIntentId = searchParams.get('payment_intent');
  useEffect(() => {
    const controller = new AbortController();
    if (paymentIntentId)
      void verifyPurchase(paymentIntentId, controller.signal)
        .catch((error: unknown) => {
          if (!controller.signal.aborted && error instanceof PaymentOutcomeError)
            setMessage(error.message);
          return false;
        })
        .then((ok) => {
          if (!controller.signal.aborted) setStatus(ok ? 'success' : 'error');
        });
    else setStatus('error');
    return () => {
      controller.abort();
    };
  }, [paymentIntentId]);

  if (status === 'loading') {
    return (
      <section className="mx-auto max-w-3xl px-4 py-20 text-center sm:px-6">
        <p className="text-muted">Confirming your payment…</p>
      </section>
    );
  }

  if (status === 'error') {
    return (
      <section className="mx-auto max-w-3xl px-4 py-20 text-center sm:px-6">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-red-100">
          <svg
            className="h-8 w-8 text-red-600"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </div>
        <h1 className="font-display mt-4 text-2xl font-bold text-foreground">
          Payment not yet confirmed
        </h1>
        <p className="mt-2 text-muted">{message}</p>
        <Link href="/orders">
          <ShadcnButton variant="primary" className="mt-6">
            Check orders
          </ShadcnButton>
        </Link>
      </section>
    );
  }

  return (
    <section className="mx-auto max-w-3xl px-4 py-20 text-center sm:px-6">
      <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-green-100">
        <svg
          className="h-8 w-8 text-green-600"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      </div>
      <h1 className="font-display mt-4 text-2xl font-bold text-foreground">Order Confirmed!</h1>
      <p className="mt-2 text-muted">
        Payment verified for this order. Return to checkout for any remaining stores.
      </p>
      {paymentIntentId && (
        <p className="mt-2 text-xs text-muted">
          Payment reference:{' '}
          <code className="rounded bg-neutral-100 px-1 py-0.5">{paymentIntentId}</code>
        </p>
      )}
      <div className="mt-6 flex items-center justify-center gap-3">
        <Link href="/orders">
          <ShadcnButton variant="primary">View My Orders</ShadcnButton>
        </Link>
        <Link href="/checkout">
          <ShadcnButton variant="secondary">Review remaining items</ShadcnButton>
        </Link>
      </div>
    </section>
  );
}

export default function CheckoutConfirmationPage() {
  return (
    <Suspense
      fallback={
        <section className="mx-auto max-w-3xl px-4 py-20 text-center sm:px-6">
          <p className="text-muted">Loading…</p>
        </section>
      }
    >
      <ConfirmationContent />
    </Suspense>
  );
}
