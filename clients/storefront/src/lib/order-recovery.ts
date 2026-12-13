import type { CheckoutSessionResponse, OrderResponse } from '@ecomsaas/contracts';
import type { PaymentTarget } from './payment-approval';
import type { ShippingInfo } from '@/components/shipping-form';
import { checkoutClient } from './api-client';
import {
  attemptKey,
  withCartLock,
  Unlinked,
  type CheckoutAccess,
  type CheckoutCart,
} from './checkout-access';
import { linkedAttempt, readAttempt, readOrder } from './checkout-receipt';
import { originalPurchase, requireMatch, sameBasket } from './checkout-request';
import { repairBinding, type RecoveryTarget, type LegacyReview } from './checkout-repair';
export { finishLegacyCheckout, type RecoveryTarget } from './checkout-repair';

type Review = RecoveryTarget & {
  kind: 'resume';
  attemptId: string;
  intent: string;
  shipping: ShippingInfo;
  fingerprint: string;
  amount: string;
  currency: string;
  items: Pick<OrderResponse['items'][number], 'productName' | 'quantity'>[];
};
type Verify = { kind: 'verify'; intent: string };
export type Recovery = LegacyReview | Review | Verify | { kind: 'unlinked' };
export type Reopened = Verify | (PaymentTarget & { kind: 'payment'; intent: string });

function binding(user: string, target: RecoveryTarget) {
  const saved = readAttempt(attemptKey(user, target.storeId));
  if (!saved?.intent || saved.orderId !== target.id) throw new Unlinked();
  const { storeId, attempt } = linkedAttempt(user, saved.intent);
  requireMatch(
    storeId === target.storeId &&
      attempt.orderId === target.id &&
      attempt.attemptId === saved.attemptId
  );
  return { ...attempt, intent: saved.intent };
}

// Both opening review and approving it run under the same checkout lock.
// The read path never consumes a receipt or requests a payment session.
async function inspect(
  access: CheckoutAccess,
  target: RecoveryTarget,
  signal?: AbortSignal,
  restoredOrder?: OrderResponse
) {
  const { user, cart, check, confirm } = access;
  const attempt = binding(user, target);
  const order = restoredOrder ?? (await readOrder(user, target.storeId, attempt, signal));
  check();
  requireMatch(order && order.referenceId === target.referenceId);
  if (attempt.confirming || order.payment.status === 'PAID') {
    requireMatch(!['CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(order.status));
    return { kind: 'verify' as const, intent: attempt.intent };
  }
  requireMatch(
    order.status === 'PLACED' &&
      order.payment.status === 'PENDING' &&
      order.metadata?.paymentSetup === 'started'
  );
  const { shipping, body, hash } = await originalPurchase(order);
  await confirm();
  await cart.persist.rehydrate();
  function stillBound() {
    check();
    const current = binding(user, target);
    requireMatch(
      !current.confirming &&
        current.intent === attempt.intent &&
        current.attemptId === attempt.attemptId &&
        current.basket === attempt.basket
    );
    const group = cart
      .getState()
      .groupedByStore()
      .find((g) => g.storeId === target.storeId);
    requireMatch(sameBasket(group, attempt) && sameBasket(group, current));
  }
  stillBound();
  const review: Review = {
    kind: 'resume',
    id: target.id,
    storeId: target.storeId,
    referenceId: target.referenceId,
    intent: attempt.intent,
    attemptId: attempt.attemptId,
    shipping,
    fingerprint: hash,
    amount: order.total.amount,
    currency: order.total.currency,
    items: order.items.map(({ productName, quantity }) => ({ productName, quantity })),
  };
  return { kind: 'ready' as const, review, body, stillBound };
}
export async function inspectRecovery(
  cart: CheckoutCart,
  target: RecoveryTarget,
  signal?: AbortSignal
): Promise<Recovery> {
  try {
    return await withCartLock(
      cart,
      async (access) => {
        const repair = await repairBinding(access, target, signal);
        if (repair?.kind === 'legacy') return repair;
        if (target.cancelled) return { kind: 'unlinked' as const };
        // The owner-scoped server page already has the payment status. Defer the
        // fresh authenticated receipt read until the buyer chooses verification.
        if (target.paid) {
          const attempt = binding(access.user, target);
          return { kind: 'verify' as const, intent: attempt.intent };
        }
        const result = await inspect(access, target, signal, repair?.order);
        return result.kind === 'ready' ? result.review : result;
      },
      signal
    );
  } catch (error) {
    if (error instanceof Unlinked) return { kind: 'unlinked' };
    throw error;
  }
}
export function resumeCheckout(
  cart: CheckoutCart,
  review: Review,
  signal?: AbortSignal
): Promise<Reopened> {
  return withCartLock<Reopened>(
    cart,
    async (access) => {
      const result = await inspect(access, review, signal);
      if (result.kind === 'verify') return result;
      const { review: fresh, body, stillBound } = result;
      requireMatch(
        fresh.attemptId === review.attemptId &&
          fresh.intent === review.intent &&
          fresh.fingerprint === review.fingerprint &&
          fresh.amount === review.amount &&
          fresh.currency === review.currency
      );
      const api = checkoutClient(access.user, stillBound);
      stillBound();
      const session = await api.post<CheckoutSessionResponse>(
        '/api/v1/stores/' +
          encodeURIComponent(review.storeId) +
          '/checkout/' +
          encodeURIComponent(review.id) +
          '/resume',
        { attemptId: fresh.attemptId, ...body },
        { signal }
      );
      stillBound();
      requireMatch(
        session.orderId === review.id &&
          session.paymentIntentId === review.intent &&
          session.amount === review.amount &&
          session.currency === review.currency
      );
      if (session.paid) return { kind: 'verify', intent: review.intent };
      const secret = session.providerData?.clientSecret;
      requireMatch(typeof secret === 'string' && secret.trim());
      return {
        kind: 'payment',
        intent: review.intent,
        clientSecret: secret,
        orderId: review.id,
        storeId: review.storeId,
        paymentIntentId: review.intent,
        fingerprint: fresh.fingerprint,
        attemptId: fresh.attemptId,
        amount: fresh.amount,
        currency: fresh.currency,
      };
    },
    signal
  );
}
