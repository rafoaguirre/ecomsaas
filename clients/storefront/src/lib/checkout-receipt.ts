import type { OrderResponse } from '@ecomsaas/contracts';
import { api, ApiError } from './api-client';
import {
  attemptKey,
  pendingKey,
  PaymentOutcomeError,
  Unlinked,
  Superseded,
  SignInRequired,
  withCartLock,
  type CheckoutCart,
  type CheckoutAccess,
} from './checkout-access';

export type Receipt = Pick<OrderResponse, 'id' | 'referenceId'>;
export type Verification =
  | { kind: 'paid' | 'pending'; order: Receipt }
  | { kind: 'unlinked' | 'review' | 'failed' | 'cancelled' | 'signIn' | 'aborted' }
  | { kind: 'unavailable'; throttled?: boolean };
export type Attempt = {
  basket: string;
  attemptId: string;
  orderId?: string;
  intent?: string;
  cartVersion: 2;
  lineIds: Record<string, string | null>;
};
function parse(raw: string) {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Unlinked();
  }
}
function validId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
function validBasket(raw: string, ids: Attempt['lineIds']) {
  const items = parse(raw);
  if (!Array.isArray(items) || !items.length) return false;
  try {
    return (
      JSON.stringify(lines({ items })) === raw &&
      items.every((i) => ids[i.productId] === null || validId(ids[i.productId]))
    );
  } catch {
    return false;
  }
}
export function readAttempt(key: string): Attempt | undefined {
  const raw = localStorage.getItem(key);
  if (raw === null) return;
  const a = parse(raw);
  if (
    a?.cartVersion !== 2 ||
    !validId(a.attemptId) ||
    typeof a.basket !== 'string' ||
    !a.lineIds ||
    typeof a.lineIds !== 'object' ||
    !validBasket(a.basket, a.lineIds) ||
    ((a.orderId !== undefined || a.intent !== undefined) &&
      (!validId(a.orderId) || !validId(a.intent)))
  )
    throw new Unlinked();
  return a;
}
export function lines(group: { items: { productId: string; quantity: number }[] }) {
  const totals = new Map<string, number>();
  for (const { productId, quantity } of group.items) {
    if (!validId(productId) || !Number.isSafeInteger(quantity) || quantity <= 0)
      throw new PaymentOutcomeError('Invalid order items. Check My Orders.');
    totals.set(productId, (totals.get(productId) ?? 0) + quantity);
  }
  return Array.from(totals, ([productId, quantity]) => ({ productId, quantity })).sort((a, b) =>
    a.productId.localeCompare(b.productId)
  );
}
export async function readOrder(
  user: string,
  storeId: string,
  attempt: Attempt,
  signal?: AbortSignal
) {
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
    ...(signal ? { signal } : {}),
  });
  if (
    order.userId !== user ||
    order.storeId !== storeId ||
    order.id !== orderId ||
    !validId(order.referenceId) ||
    !Array.isArray(order.items) ||
    !order.items.length ||
    JSON.stringify(lines(order)) !== attempt.basket ||
    order.payment?.method !== 'STRIPE' ||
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
export function receipt({ id, referenceId }: OrderResponse): Receipt {
  return { id, referenceId };
}
export async function reconcile(
  access: CheckoutAccess,
  attempt: Attempt,
  order: OrderResponse
): Promise<Verification> {
  const { cart, user, check, confirm } = access;
  check();
  const status = order.payment.status;
  if (['REFUNDED', 'PARTIALLY_REFUNDED'].includes(order.status)) return { kind: 'review' };
  if (status === 'CANCELLED') {
    if (order.status === 'CANCELLED') {
      await confirm();
      check();
      retire(user, order.storeId, attempt);
    }
    return { kind: 'cancelled' };
  }
  if (status === 'FAILED') return { kind: 'failed' };
  if (
    ![
      'PLACED',
      'CONFIRMED',
      'PROCESSING',
      'PACKED',
      'IN_TRANSIT',
      'DELIVERED',
      'COMPLETED',
    ].includes(order.status)
  )
    return { kind: 'review' };
  if (['PENDING', 'PROCESSING', 'INITIATED'].includes(status))
    return { kind: 'pending', order: receipt(order) };
  if (status !== 'PAID' || !order.payment.providerPaymentId) return { kind: 'review' };
  await confirm();
  await cart.persist.rehydrate();
  check();
  const { items, receipts } = cart.getState();
  const marker = JSON.stringify([order.id, attempt.attemptId]);
  // A single durable write is the commit point. A retry can finish cleanup without subtracting twice.
  if (!receipts.includes(marker)) {
    const bought = new Map(lines(order).map((i) => [i.productId, i.quantity]));
    cart.setState({
      receipts: [...receipts, marker],
      items: items.flatMap((item) => {
        if (
          item.storeId !== order.storeId ||
          attempt.lineIds[item.productId] !== (item.lineId ?? null)
        )
          return [item];
        const quantity = item.quantity - (bought.get(item.productId) ?? 0);
        return quantity > 0 ? [{ ...item, quantity }] : [];
      }),
    });
  }
  check();
  retire(user, order.storeId, attempt);
  cart.setState({ receipts: receipts.filter((r) => r !== marker) });
  return { kind: 'paid', order: receipt(order) };
}
export function linkedAttempt(user: string, intent: string) {
  const raw = localStorage.getItem(pendingKey(user, intent));
  if (!raw) throw new Unlinked();
  const link = parse(raw);
  if (!validId(link?.storeId) || !validId(link.orderId)) throw new Unlinked();
  const attempt = readAttempt(attemptKey(user, link.storeId));
  if (
    !attempt ||
    attempt.attemptId !== link.attemptId ||
    attempt.orderId !== link.orderId ||
    attempt.intent !== intent
  )
    throw new Unlinked();
  return { storeId: link.storeId as string, attempt };
}
// Redirect parameters are hints only. Verification never posts or confirms a payment.
export async function verifyPurchase(
  cart: CheckoutCart,
  intent: string | null,
  signal?: AbortSignal,
  expectedOrderId?: string
): Promise<Verification> {
  if (!intent) return { kind: 'unlinked' };
  try {
    return await withCartLock<Verification>(
      cart,
      async (access) => {
        const { user, check } = access;
        const { storeId, attempt } = linkedAttempt(user, intent);
        if (expectedOrderId && attempt.orderId !== expectedOrderId) return { kind: 'unlinked' };
        for (const delay of [0, 1000, 2000, 4000]) {
          check();
          if (delay)
            await new Promise<void>((resolve) => {
              const finish = () => {
                clearTimeout(timer);
                signal?.removeEventListener('abort', finish);
                resolve();
              };
              const timer = setTimeout(finish, delay);
              signal?.addEventListener('abort', finish, { once: true });
            });
          check();
          const order = await readOrder(user, storeId, attempt, signal);
          check();
          if (!order) return { kind: 'unlinked' };
          const result = await reconcile(access, attempt, order);
          if (result.kind !== 'pending' || delay === 4000) return result;
        }
        return { kind: 'unavailable' };
      },
      signal
    );
  } catch (error) {
    if (signal?.aborted || error instanceof Superseded) return { kind: 'aborted' };
    if (error instanceof SignInRequired || (error instanceof ApiError && error.status === 401))
      return { kind: 'signIn' };
    if (error instanceof Unlinked) return { kind: 'unlinked' };
    if (error instanceof PaymentOutcomeError) return { kind: 'review' };
    return error instanceof ApiError && error.status === 429
      ? { kind: 'unavailable', throttled: true }
      : { kind: 'unavailable' };
  }
}
