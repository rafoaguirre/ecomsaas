import {
  attemptKey,
  pendingKey,
  Unlinked,
  withCartLock,
  type CheckoutAccess,
  type CheckoutCart,
} from './checkout-access';
import {
  canSettle,
  checkIndex,
  readOrder,
  readSavedAttempt,
  saveBinding,
  type Receipt,
} from './checkout-receipt';
import { originalPurchase, requireMatch, sameBasket } from './checkout-request';

export type RecoveryTarget = Receipt & { storeId: string; paid?: boolean; cancelled?: boolean };
export type LegacyReview = RecoveryTarget & { kind: 'legacy'; attemptId: string; intent: string };

// Only during initial inspection. Losing a link after review must invalidate approval.
export async function repairBinding(
  access: CheckoutAccess,
  target: RecoveryTarget,
  signal?: AbortSignal
) {
  const { user, cart, check, confirm } = access;
  const key = attemptKey(user, target.storeId);
  const raw = localStorage.getItem(key);
  const saved = readSavedAttempt(key);
  if (!saved || (saved.orderId && saved.orderId !== target.id)) throw new Unlinked();
  if (
    saved.cartVersion === 2 &&
    (target.cancelled ||
      (saved.intent && localStorage.getItem(pendingKey(user, saved.intent)) !== null))
  )
    return;

  // An ID supplied by the page or local storage alone never proves the attempt.
  const order = await readOrder(user, target.storeId, saved, signal, true);
  check();
  requireMatch(order && order.id === target.id && order.referenceId === target.referenceId);
  const intent = order.payment.providerPaymentId;
  requireMatch(intent && intent.trim() && order.payment.provider === 'stripe');
  await originalPurchase(order);
  const paid = order.payment.status === 'PAID' && canSettle(order);
  const cancelled = order.payment.status === 'CANCELLED' && order.status === 'CANCELLED';
  if (target.paid) requireMatch(paid);
  if (target.cancelled) requireMatch(cancelled);
  await confirm();
  check();
  requireMatch(localStorage.getItem(key) === raw);

  if (saved.cartVersion !== 2) {
    // Older records have no line IDs. Never infer ownership of any current basket lines.
    requireMatch(paid || cancelled);
    checkIndex(user, intent, {
      storeId: target.storeId,
      orderId: target.id,
      attemptId: saved.attemptId,
    });
    return { ...target, kind: 'legacy' as const, attemptId: saved.attemptId, intent };
  }

  if (!paid) {
    requireMatch(order.status === 'PLACED' && order.payment.status === 'PENDING');
    await cart.persist.rehydrate();
    check();
    const group = cart
      .getState()
      .groupedByStore()
      .find((g) => g.storeId === target.storeId);
    requireMatch(sameBasket(group, saved) && localStorage.getItem(key) === raw);
  }
  saveBinding(user, target.storeId, saved, order.id, intent);
  return { kind: 'repaired' as const, order };
}

export function finishLegacyCheckout(
  cart: CheckoutCart,
  review: LegacyReview,
  signal?: AbortSignal
) {
  return withCartLock(
    cart,
    async (access) => {
      const key = attemptKey(access.user, review.storeId);
      const record = readSavedAttempt(key);
      requireMatch(record && record.cartVersion !== 2 && record.attemptId === review.attemptId);
      const fresh = await repairBinding(access, review, signal);
      access.check();
      requireMatch(
        fresh?.kind === 'legacy' &&
          fresh.attemptId === review.attemptId &&
          fresh.intent === review.intent
      );
      localStorage.removeItem(pendingKey(access.user, review.intent));
      localStorage.removeItem(key);
    },
    signal
  );
}
