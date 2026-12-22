'use client';
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { CartBoundary } from '@/lib/cart-provider';
import { PaymentCheck } from '@/components/payment-check';
function Confirmation() {
  const params = useSearchParams();
  const intent = params.get('payment_intent');
  const orderId = params.get('order') ?? undefined;
  return (
    <PaymentCheck
      key={JSON.stringify([orderId, intent])}
      intent={intent}
      expectedOrderId={orderId}
    />
  );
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
