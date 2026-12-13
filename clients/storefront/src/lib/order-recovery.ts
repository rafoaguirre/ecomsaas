import type { CheckoutSessionResponse, OrderResponse } from '@ecomsaas/contracts';
import type { ShippingInfo } from '@/components/shipping-form';
import { checkoutClient } from './api-client';
import {
  attemptKey,
  withCartLock,
  Unlinked,
  PaymentOutcomeError,
  type CheckoutAccess,
  type CheckoutCart,
} from './checkout-access';
import { linkedAttempt, readAttempt, readOrder, lines, type Receipt } from './checkout-receipt';
import { purchase, fingerprint, sameBasket } from './checkout-request';

export type RecoveryTarget = Receipt & { storeId: string; paid?: boolean };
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
export type Recovery = Review | Verify | { kind: 'unlinked' };
export type Reopened = Verify | { kind: 'payment'; intent: string; clientSecret: string };

function requireMatch(matches: unknown): asserts matches {
  if (!matches)
    throw new PaymentOutcomeError('Check the original order before trying another payment.');
}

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

function originalShipping(order: OrderResponse): ShippingInfo {
  const { type, recipientName, address } = order.fulfillment;
  requireMatch(type === 'SHIPPING' && recipientName && address && !address.street2);
  const { street, city, province, postalCode, country } = address;
  const shipping = { fullName: recipientName, street, city, state: province, postalCode, country };
  requireMatch(Object.values(shipping).every((v) => typeof v === 'string' && v.trim()));
  return shipping;
}

// Both opening review and approving it run under the same checkout lock.
// The read path never consumes a receipt or requests a payment session.
async function inspect(access: CheckoutAccess, target: RecoveryTarget, signal?: AbortSignal) {
  const { user, cart, check, confirm } = access;
  const attempt = binding(user, target);
  const order = await readOrder(user, target.storeId, attempt, signal);
  check();
  requireMatch(order && order.referenceId === target.referenceId);
  if (order.payment.status === 'PAID') {
    requireMatch(!['CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(order.status));
    return { kind: 'verify' as const, intent: attempt.intent };
  }
  requireMatch(
    order.status === 'PLACED' &&
      order.payment.status === 'PENDING' &&
      order.metadata?.paymentSetup === 'started'
  );
  const shipping = originalShipping(order);
  const body = purchase(lines(order), shipping);
  const hash = await fingerprint(body);
  requireMatch(hash === order.metadata.fingerprint);
  await confirm();
  await cart.persist.rehydrate();
  function stillBound() {
    check();
    const current = binding(user, target);
    requireMatch(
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
        // The owner-scoped server page already has the payment status. Defer the
        // fresh authenticated receipt read until the buyer chooses verification.
        if (target.paid) {
          const attempt = binding(access.user, target);
          return { kind: 'verify' as const, intent: attempt.intent };
        }
        const result = await inspect(access, target, signal);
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
      return { kind: 'payment', intent: review.intent, clientSecret: secret };
    },
    signal
  );
}
