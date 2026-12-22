'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ShadcnButton } from '@ecomsaas/ui/shadcn';
import { cancelCheckout, type CancellationTarget } from '@/lib/cancel-checkout';
import { useCartApi } from '@/lib/cart-provider';

const outcome = {
  cancelled: 'Reservation cancelled. Your cart is unchanged.',
  busy: 'Payment approval is in progress. Check this order again in two minutes.',
  verify: 'A payment was detected. Check the latest order status before taking any further action.',
  review:
    'We could not confirm cancellation. Do not pay again. Reload to check this order or contact support with the order reference.',
};

export function CancelReservation({
  target,
  storeName,
  onKeep,
}: {
  target: CancellationTarget;
  storeName: string;
  onKeep: () => void;
}) {
  const cart = useCartApi();
  const router = useRouter();
  const pending = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<'confirm' | 'sending' | keyof typeof outcome>('confirm');
  useEffect(() => () => pending.current?.abort(), []);

  async function submit() {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setStatus('sending');
    try {
      const result = await cancelCheckout(cart, target, request.signal);
      if (request.signal.aborted) return;
      setStatus(Object.hasOwn(outcome, result) ? result : 'review');
      if (result === 'cancelled' || result === 'verify') router.refresh();
    } catch {
      if (!request.signal.aborted) setStatus('review');
    }
  }

  return (
    <section className="mb-6 space-y-3 rounded-lg border border-border bg-white p-5">
      <h2 className="font-semibold">
        Cancel reservation · {storeName} · {target.referenceId}
      </h2>
      {status === 'confirm' ? (
        <>
          <p>
            This releases the reserved stock for this order only. Your cart and other stores stay
            unchanged. You cannot undo this action.
          </p>
          <div className="flex flex-wrap gap-3">
            <ShadcnButton onClick={onKeep}>Keep order</ShadcnButton>
            <ShadcnButton variant="ghost" onClick={submit}>
              Confirm cancellation
            </ShadcnButton>
          </div>
        </>
      ) : (
        <p role="status">
          {status === 'sending' ? 'Checking payment and cancellation…' : outcome[status]}
        </p>
      )}
      {status !== 'confirm' && status !== 'sending' && status !== 'cancelled' && (
        <button className="underline" type="button" onClick={() => window.location.reload()}>
          Reload order
        </button>
      )}
    </section>
  );
}
