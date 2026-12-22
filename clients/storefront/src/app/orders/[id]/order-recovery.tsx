'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ShadcnButton } from '@ecomsaas/ui/shadcn';
import { ApiError } from '@/lib/api-client';
import { useCartApi } from '@/lib/cart-provider';
import { attemptKey, pendingKey } from '@/lib/checkout-access';
import {
  finishLegacyCheckout,
  inspectRecovery,
  resumeCheckout,
  type Recovery,
  type RecoveryTarget,
  type Reopened,
} from '@/lib/order-recovery';
import { formatPrice } from '@/lib/formatting';
import type { PaymentIssue } from '@/lib/payment-approval';
import { PaymentCheck } from '@/components/payment-check';
import { StripeProvider } from '@/components/stripe-provider';
import { PaymentForm } from '@/components/payment-form';

type Screen =
  | Recovery
  | Reopened
  | { kind: 'checking' | 'blocked' | 'throttled' | 'done' | 'retired' | 'opening' }
  | { kind: 'confirm'; intent: string; issue?: PaymentIssue };

const recoveryGuidance = {
  throttled: 'Wait a minute, then reload to check this order before paying again.',
  unlinked: 'We couldn’t match this order to a payment. Do not start another checkout.',
  expired: 'This payment window has expired. Your reservation needs review.',
  busy: 'Another payment may be in progress. Check the order again in two minutes.',
  review: 'The payment outcome is unclear. Check the order status before trying again.',
  blocked: 'We couldn’t verify the original checkout. Reload to check the latest status.',
};

function recoveryError(error: unknown): Screen {
  if (error instanceof ApiError && error.status === 422) return { kind: 'review' };
  return { kind: error instanceof ApiError && error.status === 429 ? 'throttled' : 'blocked' };
}
export function OrderRecovery({
  id,
  referenceId,
  storeId,
  storeName,
  cancelled,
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
    void inspectRecovery(cart, { id, storeId, referenceId, paid, cancelled }, request.signal)
      .then((next) => {
        if (request.signal.aborted) return;
        if (next.kind === 'verify' && !paid) router.refresh();
        setScreen(next);
      })
      .catch((error: unknown) => {
        if (!request.signal.aborted) setScreen(recoveryError(error));
      });
    return () => request.abort();
  }, [cart, id, storeId, referenceId, paid, cancelled, router]);

  useEffect(() => {
    if (cart.scope.kind !== 'buyer' || (screen.kind !== 'resume' && screen.kind !== 'verify'))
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
  if (screen.kind === 'done' || (screen.kind === 'unlinked' && (paid || cancelled))) return null;
  if (screen.kind === 'retired')
    return (
      <p role="status" className="mb-5">
        Earlier checkout link removed. Your cart is unchanged.
      </p>
    );
  if (screen.kind === 'legacy')
    return (
      <section className="mb-6 space-y-3 rounded-lg border border-border bg-white p-5">
        <h2 className="font-semibold">Finish an earlier checkout</h2>
        <p>
          This order is resolved. Remove its old checkout link to shop at this store again. Your
          order history and current cart will stay unchanged.
        </p>
        <ShadcnButton
          variant="secondary"
          onClick={async () => {
            const signal = controller.current?.signal;
            if (!signal || signal.aborted) return;
            setScreen({ kind: 'checking' });
            try {
              await finishLegacyCheckout(cart, screen, signal);
              if (!signal.aborted) setScreen({ kind: 'retired' });
            } catch (error) {
              if (!signal.aborted) setScreen(recoveryError(error));
            }
          }}
        >
          Finish earlier checkout
        </ShadcnButton>
      </section>
    );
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
        issue={screen.issue}
        onPaid={finish}
      />
    );
  if (screen.kind === 'verify')
    return (
      <div className="mb-5">
        <ShadcnButton
          variant="secondary"
          onClick={() => setScreen({ kind: 'confirm', intent: screen.intent })}
        >
          Verify payment
        </ShadcnButton>
      </div>
    );
  if (screen.kind === 'payment')
    return (
      <section className="mb-6 space-y-4 rounded-lg border border-border bg-white p-5">
        <h2 className="font-semibold">
          Payment for {storeName} · {referenceId}
        </h2>
        <p className="whitespace-nowrap font-medium">{formatPrice(screen)}</p>
        <StripeProvider clientSecret={screen.clientSecret}>
          <PaymentForm
            payment={screen}
            onSuccess={() => setScreen({ kind: 'confirm', intent: screen.intent })}
            onUncertain={(issue) => setScreen({ kind: 'confirm', intent: screen.intent, issue })}
          />
        </StripeProvider>
      </section>
    );
  if (screen.kind !== 'resume')
    return (
      <p className="mb-6 rounded-lg bg-amber-50 p-4 text-sm text-amber-900" role="status">
        {recoveryGuidance[screen.kind]} If you need help, contact support with {storeName} ·{' '}
        {referenceId} before paying again.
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
      <h2 className="font-display text-lg font-semibold">
        Review order {storeName} · {referenceId}
      </h2>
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
      {!screen.attemptId && <p>Your current cart is separate and will stay unchanged.</p>}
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
