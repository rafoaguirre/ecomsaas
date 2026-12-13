'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ShadcnButton } from '@ecomsaas/ui/shadcn';
import { ApiError } from '@/lib/api-client';
import { useCartApi } from '@/lib/cart-provider';
import { attemptKey, pendingKey } from '@/lib/checkout-access';
import {
  inspectRecovery,
  resumeCheckout,
  type Recovery,
  type RecoveryTarget,
  type Reopened,
} from '@/lib/order-recovery';
import { formatPrice } from '@/lib/formatting';
import { PaymentCheck } from '@/components/payment-check';
import { StripeProvider } from '@/components/stripe-provider';
import { PaymentForm } from '@/components/payment-form';

type Screen =
  | Recovery
  | Reopened
  | { kind: 'checking' | 'blocked' | 'throttled' | 'done' | 'opening' }
  | { kind: 'confirm'; intent: string; uncertain: boolean };

function recoveryError(error: unknown): Screen {
  return { kind: error instanceof ApiError && error.status === 429 ? 'throttled' : 'blocked' };
}
export function OrderRecovery({
  id,
  referenceId,
  storeId,
  paid,
}: RecoveryTarget & { paid: boolean }) {
  const cart = useCartApi();
  const router = useRouter();
  const [screen, setScreen] = useState<Screen>({ kind: 'checking' });
  const [reviewing, setReviewing] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const finish = useCallback(() => {
    setScreen({ kind: 'done' });
    router.refresh();
  }, [router]);
  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    void inspectRecovery(cart, { id, storeId, referenceId, paid }, request.signal)
      .then((next) => {
        if (request.signal.aborted) return;
        if (next.kind === 'verify' && !paid) router.refresh();
        setScreen(next);
      })
      .catch((error: unknown) => {
        if (!request.signal.aborted) setScreen(recoveryError(error));
      });
    return () => request.abort();
  }, [cart, id, storeId, referenceId, paid, router]);

  useEffect(() => {
    if (
      cart.scope.kind !== 'buyer' ||
      (screen.kind !== 'resume' && screen.kind !== 'payment' && screen.kind !== 'verify')
    )
      return;
    const keys = [attemptKey(cart.scope.id, storeId), pendingKey(cart.scope.id, screen.intent)];
    function invalidate(event: StorageEvent) {
      if (event.key === null || keys.includes(event.key)) setScreen({ kind: 'blocked' });
    }
    window.addEventListener('storage', invalidate);
    return () => window.removeEventListener('storage', invalidate);
  }, [cart, storeId, screen]);

  async function openPayment() {
    const signal = controller.current?.signal;
    if (screen.kind !== 'resume' || !signal || signal.aborted) return;
    setScreen({ kind: 'opening' });
    try {
      const next = await resumeCheckout(cart, screen, signal);
      if (!signal.aborted) setScreen(next);
    } catch (error) {
      if (!signal.aborted) setScreen(recoveryError(error));
    }
  }
  if (screen.kind === 'done' || (screen.kind === 'unlinked' && paid)) return null;
  if (screen.kind === 'checking' || screen.kind === 'opening')
    return (
      <p className="mb-5 text-sm" role="status">
        Checking this reservation…
      </p>
    );
  if (screen.kind === 'confirm')
    return (
      <PaymentCheck
        alreadyPaid={paid}
        expectedOrderId={id}
        intent={screen.intent}
        uncertain={screen.uncertain}
        onPaid={finish}
      />
    );
  if (screen.kind === 'verify')
    return (
      <div className="mb-5">
        <ShadcnButton
          variant="secondary"
          onClick={() => setScreen({ kind: 'confirm', intent: screen.intent, uncertain: false })}
        >
          Verify payment
        </ShadcnButton>
      </div>
    );
  if (screen.kind === 'payment')
    return (
      <section className="mb-6 space-y-4 rounded-lg border border-border bg-white p-5">
        <h2 className="font-semibold">Payment for {referenceId}</h2>
        <StripeProvider clientSecret={screen.clientSecret}>
          <PaymentForm
            onSuccess={() =>
              setScreen({ kind: 'confirm', intent: screen.intent, uncertain: false })
            }
            onUncertain={() =>
              setScreen({ kind: 'confirm', intent: screen.intent, uncertain: true })
            }
          />
        </StripeProvider>
      </section>
    );
  if (screen.kind !== 'resume')
    return (
      <p className="mb-6 rounded-lg bg-amber-50 p-4 text-sm text-amber-900" role="status">
        {screen.kind === 'throttled'
          ? 'Wait a minute, then reload to check this order before paying again.'
          : screen.kind === 'unlinked'
            ? 'This browser has no matching checkout. Try the browser you used to place the order.'
            : 'We couldn’t verify the original checkout. Reload to check the latest status.'}{' '}
        If you need help, contact support with {referenceId} before paying again.
      </p>
    );
  if (!reviewing)
    return (
      <div className="mb-5">
        <ShadcnButton variant="primary" onClick={() => setReviewing(true)}>
          Resume checkout
        </ShadcnButton>
      </div>
    );
  const { fullName, street, city, state, postalCode, country } = screen.shipping;
  return (
    <section className="mb-6 space-y-4 rounded-lg border border-border bg-white p-5">
      <h2 className="font-display text-lg font-semibold">Review order {referenceId}</h2>
      <ul>
        {screen.items.map((item, index) => (
          <li key={index}>
            {item.quantity} × {item.productName}
          </li>
        ))}
      </ul>
      <p className="font-medium">
        Total {formatPrice({ amount: screen.amount, currency: screen.currency })}
      </p>
      <p>Only this order will resume. It will ship to the original address.</p>
      <address className="break-words not-italic">
        {fullName}
        <br />
        {street}
        <br />
        {city}, {state} {postalCode}
        <br />
        {country}
      </address>
      <div className="flex flex-wrap items-center gap-4">
        <ShadcnButton variant="primary" onClick={openPayment}>
          Continue to payment
        </ShadcnButton>
        <button type="button" className="underline" onClick={() => setReviewing(false)}>
          Back to order
        </button>
      </div>
    </section>
  );
}
