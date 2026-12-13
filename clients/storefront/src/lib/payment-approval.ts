import type { CheckoutSessionResponse } from '@ecomsaas/contracts';
import { ApiError } from './api-client';
import { cartKey } from './cart-scope';
import { readCart } from './cart-store';
import { attemptKey, withCartLock, type CheckoutCart } from './checkout-access';
import { linkedAttempt, readOrder } from './checkout-receipt';
import { originalPurchase, requireMatch, sameBasket } from './checkout-request';

export type PaymentTarget = Pick<
  CheckoutSessionResponse,
  'orderId' | 'paymentIntentId' | 'amount' | 'currency'
> & {
  storeId: string;
  attemptId: string;
  fingerprint: string;
  clientSecret: string;
};
type ProviderState = { id: string; amount: number; currency: string; status: string };
type Submission = { kind: 'retry'; message: string } | { kind: 'submitted' | 'uncertain' };
export type PaymentIssue = 'stale' | 'uncertain' | 'throttled';
type Decision = Submission | { kind: 'stale' | 'throttled' };

// Read the durable basket directly. A storage event can arrive after a submit click.
function currentAttempt(cart: CheckoutCart, target: PaymentTarget) {
  const key = cartKey(cart.scope);
  requireMatch(cart.isActive() && key && cart.scope.kind === 'buyer' && !cart.scope.restricted);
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
      async ({ user, check, confirm }) => {
        const attempt = currentAttempt(cart, target);
        const order = await readOrder(user, target.storeId, attempt, signal, true);
        check();
        requireMatch(
          order &&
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

        // The lock protects approval. The marker outlives redirects, a lost Stripe
        // response and delayed webhooks. Only a definite decline or validation error
        // may re-enable the same form. A verified receipt retires the entire record.
        const key = attemptKey(user, target.storeId);
        const marked = JSON.stringify({ ...fresh, confirming: true });
        localStorage.setItem(key, marked);
        try {
          const result = await submit();
          if (result.kind === 'retry') {
            check();
            requireMatch(localStorage.getItem(key) === marked);
            localStorage.setItem(key, JSON.stringify(fresh));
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
