import { supportsCheckoutCurrency } from '@ecomsaas/domain';
import type { CheckoutSessionResponse, OrderResponse } from '@ecomsaas/contracts';
import type { ShippingInfo } from '@/components/shipping-form';
import { api, ApiError } from './api-client';
import { createClient } from './supabase/client';
import { useCartStore, type StoreGroup } from './cart-store';

type Session = CheckoutSessionResponse & { clientSecret: string; storeName: string };
type Attempt = { basket: string; attemptId: string; orderId?: string; intent?: string };

export class PaymentOutcomeError extends Error {}

async function buyer() {
  const {
    data: { user },
    error,
  } = await createClient().auth.getUser();
  if (error || !user) throw new Error('Sign in to resume checkout.');
  return user.id;
}
function pendingKey(userId: string, intent: string) {
  return 'ecom.pending.' + userId + '.' + intent;
}
function attemptKey(userId: string, storeId: string) {
  return 'ecom.checkout.' + userId + '.' + storeId;
}
function readAttempt(key: string): Attempt | undefined {
  const saved = localStorage.getItem(key);
  return saved ? JSON.parse(saved) : undefined;
}
function lines(group: StoreGroup) {
  return group.items
    .map(({ productId, quantity }) => ({ productId, quantity }))
    .sort((a, b) => a.productId.localeCompare(b.productId));
}

// All tabs share one persisted cart. Serialize selecting an attempt and consuming a receipt.
async function withCartLock<T>(work: (user: string) => Promise<T>): Promise<T> {
  if (!navigator.locks) throw new Error('Checkout requires a browser with Web Locks over HTTPS.');
  return navigator.locks.request('ecomsaas.checkout', async () => work(await buyer()));
}

async function readOrder(user: string, storeId: string, attempt: Attempt) {
  let orderId = attempt.orderId;
  if (!orderId) {
    // A lost POST reply may still have reserved stock. Recover the original order before
    // deciding whether to resume it. A concurrent request can still be in flight on a 404.
    try {
      const found = await api.get<{ orderId: string }>(
        '/api/v1/stores/' +
          encodeURIComponent(storeId) +
          '/checkout/' +
          encodeURIComponent(attempt.attemptId),
        { cache: 'no-store' }
      );
      orderId = found.orderId;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return undefined;
      throw error;
    }
  }
  const order = await api.get<OrderResponse>('/api/v1/orders/' + encodeURIComponent(orderId), {
    cache: 'no-store',
  });
  if (
    order.userId !== user ||
    order.storeId !== storeId ||
    order.id !== orderId ||
    order.payment.method !== 'STRIPE' ||
    (order.payment.providerPaymentId && order.payment.provider !== 'stripe') ||
    (attempt.intent && order.payment.providerPaymentId !== attempt.intent)
  )
    throw new PaymentOutcomeError('Payment details do not match. Check your orders.');
  return order;
}

function retire(user: string, storeId: string, attempt: Attempt) {
  if (attempt.intent) localStorage.removeItem(pendingKey(user, attempt.intent));
  localStorage.removeItem(attemptKey(user, storeId));
}

async function reconcile(user: string, attempt: Attempt, order: OrderResponse) {
  const status = order.payment.status;
  if (status === 'CANCELLED' && order.status === 'CANCELLED') {
    retire(user, order.storeId, attempt);
    return 'cancelled';
  }
  if (status === 'REVIEW_REQUIRED')
    throw new PaymentOutcomeError(
      'Payment needs review. Check your orders and contact support before paying again.'
    );
  if (['FAILED', 'CANCELLED'].includes(status))
    throw new PaymentOutcomeError(
      'Payment failed or was cancelled. Check your orders before retrying.'
    );
  if (status !== 'PAID') return 'pending';
  if (
    !order.payment.providerPaymentId ||
    ['CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(order.status)
  )
    throw new PaymentOutcomeError('Payment needs review. Check your orders.');
  if ((await buyer()) !== user)
    throw new PaymentOutcomeError('Sign in to the original account to verify this order.');
  // Refresh before subtracting purchased quantities so another tab's additions survive.
  await useCartStore.persist.rehydrate();
  const bought = new Map<string, number>();
  for (const line of order.items)
    bought.set(line.productId, (bought.get(line.productId) ?? 0) + line.quantity);
  useCartStore.setState((state) => ({
    items: state.items.flatMap((item) => {
      if (item.storeId !== order.storeId || !bought.has(item.productId)) return [item];
      const quantity = item.quantity - (bought.get(item.productId) ?? 0);
      return quantity > 0 ? [{ ...item, quantity }] : [];
    }),
  }));
  retire(user, order.storeId, attempt);
  return 'paid';
}

export async function prepareCheckout(groups: StoreGroup[], shipping: ShippingInfo) {
  return withCartLock(async (user) => {
    await useCartStore.persist.rehydrate();
    const current = useCartStore.getState().groupedByStore();
    for (const group of groups) {
      const currencies = new Set(group.items.map((item) => item.price.currency));
      if (currencies.size !== 1 || !supportsCheckoutCurrency(group.items[0]?.price.currency ?? ''))
        throw new Error('Select one supported currency per store before checkout.');
      const live = current.find((g) => g.storeId === group.storeId);
      if (!live || JSON.stringify(lines(live)) !== JSON.stringify(lines(group)))
        throw new Error('Your cart changed in another tab. Review it before continuing.');
    }

    const sessions: Session[] = [];
    const paid: string[] = [];
    const pending: StoreGroup[] = [];
    // Resolve all older attempts before reserving anything for a new purchase.
    for (const group of groups) {
      const previous = readAttempt(attemptKey(user, group.storeId));
      if (previous) {
        const changed = previous.basket !== JSON.stringify(lines(group));
        const order = await readOrder(user, group.storeId, previous);
        const state = order && (await reconcile(user, previous, order));
        if (order && state === 'paid') {
          if (changed)
            throw new Error('An earlier payment was verified. Review the remaining items.');
          paid.push(order.id);
          continue;
        }
        if (state !== 'cancelled') {
          if (changed)
            throw new Error(
              'Review the earlier checkout for this store before paying for an edited cart.'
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
      const attempt = previous ?? { basket: JSON.stringify(items), attemptId: crypto.randomUUID() };
      localStorage.setItem(key, JSON.stringify(attempt));
      let session: CheckoutSessionResponse;
      try {
        session = await api.post<CheckoutSessionResponse>(
          '/api/v1/stores/' + group.storeId + '/checkout',
          {
            attemptId: attempt.attemptId,
            items,
            payment: { method: 'STRIPE' },
            fulfillment: {
              type: 'SHIPPING',
              recipientName: shipping.fullName.trim(),
              address: {
                street: shipping.street,
                city: shipping.city,
                province: shipping.state,
                postalCode: shipping.postalCode,
                country: shipping.country,
              },
            },
          }
        );
      } catch (error) {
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
        throw error;
      }
      if (
        !session.orderId ||
        !session.paymentIntentId ||
        (attempt.orderId && attempt.orderId !== session.orderId) ||
        (attempt.intent && attempt.intent !== session.paymentIntentId)
      )
        throw new PaymentOutcomeError(
          'Checkout returned unexpected payment details. Check your orders.'
        );
      const linked = { ...attempt, orderId: session.orderId, intent: session.paymentIntentId };
      localStorage.setItem(key, JSON.stringify(linked));
      localStorage.setItem(
        pendingKey(user, session.paymentIntentId),
        JSON.stringify({
          orderId: session.orderId,
          storeId: group.storeId,
          attemptId: attempt.attemptId,
        })
      );
      if (session.paid) {
        const order = await readOrder(user, group.storeId, linked);
        if (!order || (await reconcile(user, linked, order)) !== 'paid')
          throw new Error('Check your existing order before continuing.');
        paid.push(session.orderId);
        continue;
      }
      const secret = session.providerData?.clientSecret;
      if (typeof secret !== 'string' || !secret) throw new Error('Payment setup is incomplete.');
      sessions.push({ ...session, clientSecret: secret, storeName: group.storeName });
    }
    return { sessions, paid, deferred: false };
  });
}

// A redirect is a hint to refresh the authenticated order, never a receipt.
export async function verifyPurchase(intent: string, signal?: AbortSignal) {
  return withCartLock(async (user) => {
    if (signal?.aborted) return false;
    const raw = localStorage.getItem(pendingKey(user, intent));
    if (!raw) return false;
    const { orderId, storeId, attemptId } = JSON.parse(raw);
    const saved = readAttempt(attemptKey(user, storeId));
    if (
      !saved ||
      saved.attemptId !== attemptId ||
      saved.orderId !== orderId ||
      saved.intent !== intent
    )
      return false;
    // Both an inline confirmation and its redirect can run in the same rate-limit window.
    for (const waitMs of [0, 1000, 2000, 4000]) {
      if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
      if (signal?.aborted) return false;
      const order = await readOrder(user, storeId, saved);
      if (!order || signal?.aborted) return false;
      const state = await reconcile(user, saved, order);
      if (state === 'paid') return true;
      if (state === 'cancelled')
        throw new PaymentOutcomeError(
          'Payment was cancelled. You can review your cart and try again.'
        );
    }
    return false;
  });
}
