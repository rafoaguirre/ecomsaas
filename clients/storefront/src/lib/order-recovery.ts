import type { CheckoutSessionResponse, OrderResponse } from '@ecomsaas/contracts';
import type { PaymentTarget } from './payment-approval';
import type { ShippingInfo } from '@/components/shipping-form';
import { requestRecovery } from './checkout-recovery-api';
import { checkoutClient } from './api-client';
import {
  attemptKey,
  withCartLock,
  Unlinked,
  type CheckoutAccess,
  type CheckoutCart,
} from './checkout-access';
import {
  historyUnchanged,
  linkedAttempt,
  readAttempt,
  readOrder,
  readOwnedOrder,
} from './checkout-receipt';
import {
  fingerprint,
  purchase,
  originalPurchase,
  requireMatch,
  sameBasket,
} from './checkout-request';
import { repairBinding, type RecoveryTarget, type EarlierReview } from './checkout-repair';
export { finishEarlierCheckout, type RecoveryTarget } from './checkout-repair';

type Review = RecoveryTarget & {
  kind: 'resume';
  attemptId?: string;
  rejectedAttemptId?: string;
  buyerId: string;
  intent: string;
  shipping: ShippingInfo;
  fingerprint: string;
  amount: string;
  currency: string;
  items: Pick<OrderResponse['items'][number], 'productName' | 'quantity'>[];
};
type Verify = { kind: 'verify'; intent: string };
type Stopped = { kind: 'busy' | 'expired' | 'review' | 'release' };
export type Recovery = EarlierReview | Review | Verify | Stopped | { kind: 'unlinked' };
export type Reopened = Verify | Stopped | (PaymentTarget & { kind: 'payment'; intent: string });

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
  restoredOrder?: OrderResponse,
  fromHistory = false,
  rejectedAttemptId?: string
) {
  const { user, cart, check, confirm } = access;
  const attempt = fromHistory ? undefined : binding(user, target);
  const order =
    restoredOrder ??
    (attempt
      ? await readOrder(user, target.storeId, attempt, signal)
      : await readOwnedOrder(access, target.id, signal));
  check();
  requireMatch(
    order && order.referenceId === target.referenceId && order.storeId === target.storeId
  );
  const intent = order.payment.providerPaymentId ?? '';
  requireMatch(intent.trim());
  if (order.status === 'PLACED' && order.payment.status === 'CANCELLED') {
    return { kind: 'release' as const };
  }
  const recentConfirmation =
    attempt?.confirming && (!attempt.confirmingAt || Date.now() - attempt.confirmingAt < 120000);
  if (recentConfirmation || order.payment.status === 'PAID') {
    requireMatch(!['CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(order.status));
    return { kind: 'verify' as const, intent };
  }
  requireMatch(
    order.status === 'PLACED' &&
      order.payment.status === 'PENDING' &&
      order.metadata?.paymentSetup === 'started'
  );
  const { shipping, body, hash } = await originalPurchase(order);
  await confirm();
  if (attempt) await cart.persist.rehydrate();
  const stillBound = () => {
    check();
    if (!attempt) {
      requireMatch(historyUnchanged(user, target.storeId, intent, rejectedAttemptId));
      return;
    }
    const current = binding(user, target);
    requireMatch(
      current.confirming === attempt.confirming &&
        current.confirmingAt === attempt.confirmingAt &&
        current.intent === attempt.intent &&
        current.attemptId === attempt.attemptId &&
        current.basket === attempt.basket
    );
    const group = cart
      .getState()
      .groupedByStore()
      .find((g) => g.storeId === target.storeId);
    requireMatch(sameBasket(group, attempt) && sameBasket(group, current));
  };
  stillBound();
  const review: Review = {
    kind: 'resume',
    id: target.id,
    storeId: target.storeId,
    referenceId: target.referenceId,
    buyerId: user,
    intent,
    attemptId: attempt?.attemptId,
    rejectedAttemptId,
    shipping,
    fingerprint: hash,
    amount: order.total.amount,
    currency: order.total.currency,
    items: order.items.map(({ productName, quantity }) => ({ productName, quantity })),
  };
  return { kind: 'ready' as const, review, body, stillBound, attempt };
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
        if (
          !target.paid &&
          !target.cancelled &&
          localStorage.getItem(attemptKey(access.user, target.storeId)) === null
        ) {
          const result = await inspect(access, target, signal, undefined, true);
          return result.kind === 'ready' ? result.review : result;
        }
        const repair = await repairBinding(access, target, signal);
        if (repair?.kind === 'legacy' || repair?.kind === 'conflict') return repair;
        if (repair?.kind === 'history') {
          const result = await inspect(
            access,
            target,
            signal,
            repair.order,
            true,
            repair.rejectedAttemptId
          );
          return result.kind === 'ready' ? result.review : result;
        }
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
async function recheck(access: CheckoutAccess, review: Review, signal?: AbortSignal) {
  requireMatch(access.user === review.buyerId);
  const repair = review.rejectedAttemptId
    ? await repairBinding(access, review, signal, review.rejectedAttemptId)
    : undefined;
  if (review.rejectedAttemptId)
    requireMatch(
      repair?.kind === 'history' && repair.rejectedAttemptId === review.rejectedAttemptId
    );
  const result = await inspect(
    access,
    review,
    signal,
    repair?.kind === 'history' ? repair.order : undefined,
    review.attemptId === undefined,
    review.rejectedAttemptId
  );
  if (result.kind !== 'ready') return result;
  const { review: fresh, stillBound } = result;
  requireMatch(
    fresh.attemptId === review.attemptId &&
      fresh.intent === review.intent &&
      fresh.fingerprint === review.fingerprint &&
      fresh.amount === review.amount &&
      fresh.currency === review.currency
  );
  stillBound();

  return result;
}

export function correctShipping(
  cart: CheckoutCart,
  review: Review,
  shipping: ShippingInfo,
  signal?: AbortSignal
) {
  return withCartLock<Review | Verify | Stopped>(
    cart,
    async (access) => {
      const result = await recheck(access, review, signal);
      if (result.kind !== 'ready') return result;
      // inspect() stops recent confirmations. After the cooldown the server still
      // has to verify the unpaid intent. Only a successful resume clears the marker.
      const body = purchase(result.body.items, shipping);
      const next = await fingerprint(body);
      requireMatch(next !== review.fingerprint);
      await access.confirm();
      result.stillBound();
      const { recipientName, address } = body.fulfillment;
      const response = await requestRecovery(
        access,
        review.storeId,
        review.id,
        {
          mode: 'shipping',
          recipientName,
          address,
          paymentIntentId: review.intent,
          fingerprint: review.fingerprint,
          amount: review.amount,
          currency: review.currency,
        },
        signal
      );
      await access.confirm();
      result.stillBound();
      if (response.kind === 'verify') return { kind: 'verify', intent: review.intent };
      if (response.kind === 'expired' || response.kind === 'busy' || response.kind === 'review')
        return { kind: response.kind };
      requireMatch(response.kind === 'updated' && response.fingerprint === next);
      return { ...result.review, shipping, fingerprint: next };
    },
    signal,
    'immediate'
  );
}

export function resumeCheckout(
  cart: CheckoutCart,
  review: Review,
  signal?: AbortSignal
): Promise<Reopened> {
  return withCartLock<Reopened>(
    cart,
    async (access) => {
      const result = await recheck(access, review, signal);
      if (result.kind !== 'ready') return result;
      const { review: fresh, body, stillBound } = result;
      let session: CheckoutSessionResponse;
      if (!result.attempt || result.attempt.confirming) {
        const response = await requestRecovery(
          access,
          review.storeId,
          review.id,
          {
            mode: 'resume',
            paymentIntentId: review.intent,
            fingerprint: fresh.fingerprint,
            amount: fresh.amount,
            currency: fresh.currency,
          },
          signal
        );
        stillBound();
        if (response.kind === 'verify') return { kind: 'verify', intent: review.intent };
        if (response.kind === 'expired' || response.kind === 'busy' || response.kind === 'review')
          return { kind: response.kind };
        requireMatch(response.kind === 'ready');
        session = response.session;
      } else {
        session = await checkoutClient(access.user, stillBound).post<CheckoutSessionResponse>(
          '/api/v1/stores/' +
            encodeURIComponent(review.storeId) +
            '/checkout/' +
            encodeURIComponent(review.id) +
            '/resume',
          { attemptId: fresh.attemptId, ...body },
          { signal }
        );
      }
      await access.confirm();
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
      if (result.attempt?.confirming) {
        const restored = { ...result.attempt, confirming: undefined, confirmingAt: undefined };
        localStorage.setItem(attemptKey(access.user, review.storeId), JSON.stringify(restored));
      }
      return {
        kind: 'payment',
        buyerId: access.user,
        intent: review.intent,
        clientSecret: secret,
        orderId: review.id,
        storeId: review.storeId,
        paymentIntentId: review.intent,
        fingerprint: fresh.fingerprint,
        attemptId: fresh.attemptId,
        rejectedAttemptId: fresh.rejectedAttemptId,
        amount: fresh.amount,
        currency: fresh.currency,
      };
    },
    signal
  );
}
