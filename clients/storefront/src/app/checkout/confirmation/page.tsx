'use client';
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { CartBoundary } from '@/lib/cart-provider';
import { PaymentCheck } from '@/components/payment-check';
function Confirmation() {
  const intent = useSearchParams().get('payment_intent');
  return <PaymentCheck key={intent} intent={intent} />;
}
export default function CheckoutConfirmationPage() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <CartBoundary>
        <Confirmation />
      </CartBoundary>
    </Suspense>
  );
}
