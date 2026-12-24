import { fingerprint, purchase, sameBasket } from './checkout-request';
import { supportsCheckoutCurrency } from '@ecomsaas/domain';
import type { CheckoutSessionResponse } from '@ecomsaas/contracts';
import type { ShippingInfo } from '@/components/shipping-form';
import { checkoutClient, ApiError } from './api-client';
import type { StoreGroup } from './cart-store';
import {
  attemptKey,
  withCartLock,
  PaymentOutcomeError,
  type CheckoutCart,
} from './checkout-access';
import {
  CheckoutConflict,
  lookupAttempt,
  readAttempt,
  saveBinding,
  readOrder,
  lines,
  reconcile,
  receipt,
  type Receipt,
  type Attempt,
} from './checkout-receipt';
import type { PaymentTarget } from './payment-approval';

export { verifyPurchase, type Receipt, type Verification } from './checkout-receipt';
type Session = CheckoutSessionResponse & PaymentTarget & { storeName: string };

export async function prepareCheckout(
  cart: CheckoutCart,
  groups: StoreGroup[],
  shipping: ShippingInfo
) {
  return withCartLock(cart, async (access) => {
    const { user, check, confirm } = access;
    if (!groups.length) throw new Error('Review your cart before checkout.');
    const api = checkoutClient(user, check);
    await cart.persist.rehydrate();
    check();
    const current = cart.getState().groupedByStore();
    for (const group of groups) {
      const currencies = new Set(group.items.map((item) => item.price.currency));
      if (currencies.size !== 1 || !supportsCheckoutCurrency(group.items[0]?.price.currency ?? ''))
        throw new Error('Select one supported currency per store before checkout.');
      const live = current.find((g) => g.storeId === group.storeId);
      if (!live || JSON.stringify(lines(live)) !== JSON.stringify(lines(group)))
        throw new Error('Your cart changed in another tab. Review it before continuing.');
    }

    const sessions: Session[] = [];
    const paid: Receipt[] = [];
    const pending: StoreGroup[] = [];
    // Resolve all older attempts before reserving anything for a new purchase.
    for (const group of groups) {
      const previous = readAttempt(attemptKey(user, group.storeId));
      if (previous) {
        const changed = !sameBasket(group, previous);
        const order = await readOrder(user, group.storeId, previous);
        check();
        const outcome = order && (await reconcile(access, previous, order));
        const state = outcome?.kind;
        if (
          state === 'failed' ||
          state === 'review' ||
          (state === 'cancelled' && order?.status !== 'CANCELLED')
        )
          throw new PaymentOutcomeError(
            state === 'cancelled'
              ? 'Payment was cancelled. Check My Orders.'
              : 'Check My Orders before paying again. This payment needs review.'
          );
        if (order && state === 'paid') {
          if (changed)
            throw new Error('An earlier payment was verified. Review the remaining items.');
          paid.push(receipt(order));
          continue;
        }
        if (state !== 'cancelled') {
          if (previous.confirming)
            throw new PaymentOutcomeError(
              'Payment may still be in progress. Check My Orders before trying again.'
            );
          if (changed)
            throw new Error(
              'Review the earlier checkout for this store before paying for an edited cart.'
            );
          if (
            order &&
            order.metadata?.fingerprint !== (await fingerprint(purchase(lines(group), shipping)))
          )
            throw new PaymentOutcomeError(
              'Shipping differs from an existing reservation. Review or correct that order in My Orders before paying.'
            );
          if (order && (order.status !== 'PLACED' || order.payment.status !== 'PENDING'))
            throw new PaymentOutcomeError(
              'Payment still in progress. Check your orders before retrying.'
            );
        }
      }
      pending.push(group);
    }

    for (const group of pending) {
      const items = lines(group);
      const key = attemptKey(user, group.storeId);
      const previous = readAttempt(key);
      const attempt: Attempt = previous ?? {
        cartVersion: 2,
        lineIds: Object.fromEntries(group.items.map((i) => [i.productId, i.lineId ?? null])),
        basket: JSON.stringify(items),
        attemptId: crypto.randomUUID(),
      };
      const body = purchase(items, shipping);
      const hash = await fingerprint(body);
      await confirm();
      await cart.persist.rehydrate();
      check();
      const fresh = cart
        .getState()
        .groupedByStore()
        .find((g) => g.storeId === group.storeId);
      if (!sameBasket(fresh, attempt))
        throw new Error('Your cart changed in another tab. Review it before continuing.');
      localStorage.setItem(key, JSON.stringify(attempt));
      let session: CheckoutSessionResponse;
      try {
        session = await api.post<CheckoutSessionResponse>(
          '/api/v1/stores/' + group.storeId + '/checkout',
          {
            attemptId: attempt.attemptId,
            ...body,
          }
        );
      } catch (error) {
        check();
        if (
          error instanceof ApiError &&
          error.status === 409 &&
          error.reason === 'CHECKOUT_CONFLICT'
        ) {
          // Preserve the rejected attempt even when the lookup response is lost.
          const found = await lookupAttempt(user, group.storeId, attempt.attemptId).catch(
            () => undefined
          );
          check();
          if (found && 'conflictOrderId' in found)
            throw new CheckoutConflict(found.conflictOrderId);
          throw error;
        }
        // Only an unambiguous rejection of the first request can release an unused key.
        if (
          !previous &&
          error instanceof ApiError &&
          [400, 401, 403, 404, 409, 429].includes(error.status)
        )
          localStorage.removeItem(key);
        // A later store can hit the checkout request limit. Let buyers finish
        // the prepared sessions instead of repeatedly reserving the same batch.
        if (error instanceof ApiError && error.status === 429) {
          if (sessions.length || paid.length) return { sessions, paid, deferred: true };
          throw new Error('Please wait a minute before resuming checkout.');
        }
        if (
          error instanceof TypeError ||
          error instanceof SyntaxError ||
          (error instanceof ApiError && (error.status === 408 || error.status >= 500))
        ) {
          // The current store may already have a reservation. Preserve its
          // attempt, stop the batch and keep earlier verified stores usable.
          if (sessions.length || paid.length) return { sessions, paid, deferred: true };
          throw new PaymentOutcomeError(
            'We lost the order response. Check My Orders to resume any pending orders before trying again.'
          );
        }
        throw error;
      }
      check();
      if (
        !session.orderId ||
        !session.paymentIntentId ||
        (attempt.orderId && attempt.orderId !== session.orderId) ||
        (attempt.intent && attempt.intent !== session.paymentIntentId)
      )
        throw new PaymentOutcomeError(
          'Checkout returned unexpected payment details. Check your orders.'
        );
      const linked = saveBinding(
        user,
        group.storeId,
        attempt,
        session.orderId,
        session.paymentIntentId
      );
      if (session.paid) {
        const order = await readOrder(user, group.storeId, linked);
        if (!order || (await reconcile(access, linked, order)).kind !== 'paid')
          throw new Error('Check your existing order before continuing.');
        paid.push(receipt(order));
        continue;
      }
      const secret = session.providerData?.clientSecret;
      if (typeof secret !== 'string' || !secret) throw new Error('Payment setup is incomplete.');
      sessions.push({
        ...session,
        buyerId: user,
        clientSecret: secret,
        storeName: group.storeName,
        storeId: group.storeId,
        attemptId: attempt.attemptId,
        fingerprint: hash,
      });
    }
    return { sessions, paid, deferred: false };
  });
}
