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
  CheckoutConflict,
  historyUnchanged,
  readOwnedOrder,
  lines,
  checkIndex,
  readOrder,
  readSavedAttempt,
  saveBinding,
  type Receipt,
} from './checkout-receipt';
import { originalPurchase, requireMatch, sameBasket } from './checkout-request';

export type RecoveryTarget = Receipt & { storeId: string; paid?: boolean; cancelled?: boolean };
export type EarlierReview = RecoveryTarget & {
  kind: 'legacy' | 'conflict';
  paid: boolean;
  cancelled: boolean;
  attemptId: string;
  intent: string;
  buyerId: string;
};

// Only initial inspection may restore a missing receipt. Rechecking a refusal
// must never silently adopt a different attempt or bind the current cart.
export async function repairBinding(
  access: CheckoutAccess,
  target: RecoveryTarget,
  signal?: AbortSignal,
  expectedRejection?: string
) {
  const { user, cart, check, confirm } = access;
  const key = attemptKey(user, target.storeId);
  const raw = localStorage.getItem(key);
  const saved = readSavedAttempt(key);
  if (!saved || (saved.orderId && saved.orderId !== target.id)) throw new Unlinked();
  if (expectedRejection) requireMatch(saved.attemptId === expectedRejection);
  if (
    saved.cartVersion === 2 &&
    ((target.cancelled && saved.orderId) ||
      (saved.intent && localStorage.getItem(pendingKey(user, saved.intent)) !== null))
  )
    return;

  // An ID supplied by the page or local storage alone never proves the attempt.
  let order;
  let rejected = false;
  try {
    order = await readOrder(user, target.storeId, saved, signal, true);
    requireMatch(!expectedRejection);
  } catch (error) {
    if (!(error instanceof CheckoutConflict) || saved.cartVersion !== 2) throw error;
    check();
    requireMatch(error.orderId === target.id);
    order = await readOwnedOrder(access, target.id, signal);
    requireMatch(order.storeId === target.storeId && JSON.stringify(lines(order)) === saved.basket);
    rejected = true;
  }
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

  // The order may have settled since the server rendered the page. Bind the
  // next check to the outcome we just verified, even for older checkout links.
  const earlier = { ...target, paid, cancelled, buyerId: user, attemptId: saved.attemptId, intent };
  if (rejected) {
    requireMatch(historyUnchanged(user, target.storeId, intent, saved.attemptId));
    if (paid || cancelled) return { ...earlier, kind: 'conflict' as const };
    return { kind: 'history' as const, order, rejectedAttemptId: saved.attemptId };
  }

  if (saved.cartVersion !== 2) {
    // Older records have no line IDs. Never infer ownership of any current basket lines.
    requireMatch(paid || cancelled);
    checkIndex(user, intent, {
      storeId: target.storeId,
      orderId: target.id,
      attemptId: saved.attemptId,
    });
    return { ...earlier, kind: 'legacy' as const };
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

export function finishEarlierCheckout(
  cart: CheckoutCart,
  review: EarlierReview,
  signal?: AbortSignal
) {
  return withCartLock(
    cart,
    async (access) => {
      const key = attemptKey(access.user, review.storeId);
      const record = readSavedAttempt(key);
      requireMatch(
        access.user === review.buyerId && record && record.attemptId === review.attemptId
      );
      requireMatch((record.cartVersion === 2) === (review.kind === 'conflict'));
      const fresh = await repairBinding(
        access,
        review,
        signal,
        review.kind === 'conflict' ? review.attemptId : undefined
      );
      access.check();
      requireMatch(
        fresh?.kind === review.kind &&
          fresh.attemptId === review.attemptId &&
          fresh.intent === review.intent
      );
      if (review.kind === 'legacy') localStorage.removeItem(pendingKey(access.user, review.intent));
      localStorage.removeItem(key);
    },
    signal
  );
}
