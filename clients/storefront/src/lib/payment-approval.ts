import type { CheckoutSessionResponse } from '@ecomsaas/contracts';
import { ApiError } from './api-client';
import { requestRecovery } from './checkout-recovery-api';
import { cartKey } from './cart-scope';
import { readCart } from './cart-store';
import { attemptKey, withCartLock, type CheckoutCart } from './checkout-access';
import {
  historyUnchanged,
  lookupAttempt,
  linkedAttempt,
  readOrder,
  readOwnedOrder,
} from './checkout-receipt';
import { originalPurchase, requireMatch, sameBasket } from './checkout-request';

export type PaymentTarget = Pick<
  CheckoutSessionResponse,
  'orderId' | 'paymentIntentId' | 'amount' | 'currency'
> & {
  storeId: string;
  buyerId: string;
  attemptId?: string;
  rejectedAttemptId?: string;
  fingerprint: string;
  clientSecret: string;
};
type ProviderState = { id: string; amount: number; currency: string; status: string };
type Submission = { kind: 'retry'; message: string } | { kind: 'submitted' | 'uncertain' };
export type PaymentIssue = 'stale' | 'uncertain' | 'throttled' | 'busy';
type Decision = Submission | { kind: 'stale' | 'throttled' | 'busy' };

// Keep a one-use retry capability only on the form that observed a definite decline.
const retries = new WeakMap<PaymentTarget, string>();
const submitted = new WeakSet<PaymentTarget>();

// Read the durable basket directly. A storage event can arrive after a submit click.
function currentAttempt(cart: CheckoutCart, target: PaymentTarget) {
  const key = cartKey(cart.scope);
  requireMatch(cart.isActive() && key && cart.scope.kind === 'buyer' && !cart.scope.restricted);
  requireMatch(cart.scope.id === target.buyerId && !submitted.has(target));
  if (target.attemptId === undefined) {
    requireMatch(
      historyUnchanged(
        target.buyerId,
        target.storeId,
        target.paymentIntentId,
        target.rejectedAttemptId
      )
    );
    return;
  }
  const { storeId, attempt } = linkedAttempt(cart.scope.id, target.paymentIntentId);
  requireMatch(
    !attempt.confirming &&
      storeId === target.storeId &&
      attempt.attemptId === target.attemptId &&
      attempt.orderId === target.orderId
  );
  const items = readCart(key).items.filter((item) => item.storeId === storeId);
  requireMatch(items.length && sameBasket({ items }, attempt));
  return attempt;
}

export function paymentIsCurrent(cart: CheckoutCart, target: PaymentTarget) {
  try {
    currentAttempt(cart, target);
    return true;
  } catch {
    return false;
  }
}

export async function confirmPurchase(
  cart: CheckoutCart,
  target: PaymentTarget,
  readProvider: () => Promise<ProviderState | undefined>,
  submit: () => Promise<Submission>,
  signal?: AbortSignal
): Promise<Decision> {
  try {
    return await withCartLock<Decision>(
      cart,
      async (access) => {
        const { user, check, confirm } = access;
        const attempt = currentAttempt(cart, target);
        if (target.rejectedAttemptId) {
          const found = await lookupAttempt(user, target.storeId, target.rejectedAttemptId, signal);
          check();
          requireMatch(
            found && 'conflictOrderId' in found && found.conflictOrderId === target.orderId
          );
        }
        const order = attempt
          ? await readOrder(user, target.storeId, attempt, signal, true)
          : await readOwnedOrder(access, target.orderId, signal);
        check();
        requireMatch(
          order &&
            order.storeId === target.storeId &&
            order.payment.providerPaymentId === target.paymentIntentId &&
            order.status === 'PLACED' &&
            order.payment.status === 'PENDING' &&
            order.total.amount === target.amount &&
            order.total.currency === target.currency
        );
        const { hash } = await originalPurchase(order);
        requireMatch(hash === target.fingerprint);
        check();
        const provider = await readProvider();
        requireMatch(
          provider &&
            provider.id === target.paymentIntentId &&
            String(provider.amount) === target.amount &&
            provider.currency.toUpperCase() === target.currency &&
            ['requires_payment_method', 'requires_confirmation'].includes(provider.status)
        );
        await confirm();
        check();
        const fresh = currentAttempt(cart, target);
        requireMatch(JSON.stringify(fresh) === JSON.stringify(attempt));

        const started = Date.now();
        const approval = await requestRecovery(
          access,
          target.storeId,
          target.orderId,
          {
            mode: 'approve',
            paymentIntentId: target.paymentIntentId,
            fingerprint: target.fingerprint,
            amount: target.amount,
            currency: target.currency,
            previousApproval: retries.get(target),
          },
          signal
        );
        if (approval.kind === 'busy') return { kind: 'busy' };
        requireMatch(approval.kind === 'approved' && approval.approvalId);
        await confirm();
        check();
        requireMatch(
          Date.now() - started < 60000 &&
            JSON.stringify(currentAttempt(cart, target)) === JSON.stringify(fresh)
        );
        const key = attemptKey(user, target.storeId);
        const marked = JSON.stringify({ ...fresh, confirming: true, confirmingAt: Date.now() });
        if (fresh) localStorage.setItem(key, marked);
        submitted.add(target);
        retries.delete(target);
        try {
          const result = await submit();
          if (result.kind === 'retry') {
            check();
            if (fresh) {
              requireMatch(localStorage.getItem(key) === marked);
              localStorage.setItem(key, JSON.stringify(fresh));
            }
            submitted.delete(target);
            retries.set(target, approval.approvalId);
            if (!paymentIsCurrent(cart, target)) return { kind: 'stale' };
          }
          return result;
        } catch {
          return { kind: 'uncertain' };
        }
      },
      signal,
      'immediate'
    );
  } catch (error) {
    return { kind: error instanceof ApiError && error.status === 429 ? 'throttled' : 'stale' };
  }
}
