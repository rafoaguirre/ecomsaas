import type { CheckoutAttemptResponse, OrderResponse } from '@ecomsaas/contracts';
import { api, ApiError, checkoutClient } from './api-client';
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

export type Receipt = Pick<OrderResponse, 'id' | 'referenceId'> & { storeName?: string };
export type Verification =
  | { kind: 'paid' | 'pending'; order: Receipt }
  | { kind: 'unlinked' | 'review' | 'failed' | 'cancelled' | 'signIn' | 'aborted' }
  | { kind: 'unavailable'; throttled?: boolean };
type OrderIdentity = {
  basket: string;
  attemptId: string;
  orderId?: string;
  intent?: string;
};
export type LegacyAttempt = OrderIdentity & { cartVersion?: never };
export type Attempt = OrderIdentity & {
  cartVersion: 2;
  confirming?: true;
  confirmingAt?: number;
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
function validBasket(raw: string, ids?: Attempt['lineIds']) {
  const items = parse(raw);
  if (!Array.isArray(items) || !items.length) return false;
  try {
    return (
      JSON.stringify(lines({ items })) === raw &&
      (!ids || items.every((i) => ids[i.productId] === null || validId(ids[i.productId])))
    );
  } catch {
    return false;
  }
}
export function readSavedAttempt(key: string): Attempt | LegacyAttempt | undefined {
  const raw = localStorage.getItem(key);
  if (raw === null) return;
  const a = parse(raw);
  if (
    !validId(a?.attemptId) ||
    typeof a.basket !== 'string' ||
    ((a.orderId !== undefined || a.intent !== undefined) &&
      (!validId(a.orderId) || !validId(a.intent)))
  )
    throw new Unlinked();
  if (
    a.cartVersion === undefined &&
    a.lineIds === undefined &&
    a.confirming === undefined &&
    validBasket(a.basket)
  )
    return a as LegacyAttempt;
  if (
    a.cartVersion !== 2 ||
    (a.confirming !== undefined && a.confirming !== true) ||
    (a.confirmingAt !== undefined &&
      (!a.confirming || !Number.isSafeInteger(a.confirmingAt) || a.confirmingAt <= 0)) ||
    !a.lineIds ||
    typeof a.lineIds !== 'object' ||
    Array.isArray(a.lineIds) ||
    !validBasket(a.basket, a.lineIds)
  )
    throw new Unlinked();
  return a as Attempt;
}
export function readAttempt(key: string): Attempt | undefined {
  const saved = readSavedAttempt(key);
  if (saved && saved.cartVersion !== 2) throw new Unlinked();
  return saved;
}
export function checkIndex(
  user: string,
  intent: string,
  link: { storeId: string; orderId: string; attemptId: string }
) {
  const existing = localStorage.getItem(pendingKey(user, intent));
  if (existing === null) return;
  const other = parse(existing);
  if (
    other?.orderId !== link.orderId ||
    other.storeId !== link.storeId ||
    other.attemptId !== link.attemptId
  )
    throw new PaymentOutcomeError('This payment is linked to another checkout. Check My Orders.');
}
export function saveBinding(
  user: string,
  storeId: string,
  attempt: Attempt,
  orderId: string,
  intent: string
) {
  const index = pendingKey(user, intent);
  const link = { orderId, storeId, attemptId: attempt.attemptId };
  checkIndex(user, intent, link);
  const linked = { ...attempt, orderId, intent };
  localStorage.setItem(attemptKey(user, storeId), JSON.stringify(linked));
  localStorage.setItem(index, JSON.stringify(link));
  return linked;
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
// Order history and redirects can identify a reservation without a cart receipt.
// Never infer the identity of any current cart lines from this lookup.
export async function readOwnedOrder(
  access: CheckoutAccess,
  orderId: string,
  signal?: AbortSignal
) {
  const { user, check } = access;
  const order = await checkoutClient(user, check).get<OrderResponse>(
    '/api/v1/orders/' + encodeURIComponent(orderId),
    { cache: 'no-store', signal }
  );
  check();
  if (
    order.userId !== user ||
    order.id !== orderId ||
    !validId(order.referenceId) ||
    !validId(order.storeId) ||
    order.payment?.method !== 'STRIPE' ||
    order.payment.provider !== 'stripe' ||
    !validId(order.payment.providerPaymentId) ||
    order.metadata?.paymentSetup !== 'started' ||
    !Array.isArray(order.items) ||
    !order.items.length
  )
    throw new Unlinked();
  return order;
}

export class CheckoutConflict extends PaymentOutcomeError {
  constructor(readonly orderId: string) {
    super('Another checkout already reserved these items. Review that order in My Orders.');
  }
}

export async function lookupAttempt(
  user: string,
  storeId: string,
  attemptId: string,
  signal?: AbortSignal
) {
  try {
    const found = await checkoutClient(user, () => {
      if (signal?.aborted) throw new Superseded();
    }).get<CheckoutAttemptResponse>(
      '/api/v1/stores/' +
        encodeURIComponent(storeId) +
        '/checkout/' +
        encodeURIComponent(attemptId),
      { cache: 'no-store', ...(signal ? { signal } : {}) }
    );
    if (
      found &&
      'conflictOrderId' in found &&
      !('orderId' in found) &&
      validId(found.conflictOrderId)
    )
      return found;
    if (found && 'orderId' in found && !('conflictOrderId' in found) && validId(found.orderId))
      return found;
    throw new PaymentOutcomeError('Order does not match this checkout.');
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return undefined;
    throw error;
  }
}

// History recovery never consumes this browser's items. A rejected attempt is
// kept until the buyer explicitly retires it on the verified terminal order.
export function historyUnchanged(
  user: string,
  storeId: string,
  intent: string,
  rejectedAttemptId?: string
) {
  if (localStorage.getItem(pendingKey(user, intent)) !== null) return false;
  const saved = readAttempt(attemptKey(user, storeId));
  if (rejectedAttemptId === undefined) return !saved;
  return (
    saved?.attemptId === rejectedAttemptId && !saved.orderId && !saved.intent && !saved.confirming
  );
}

export async function readOrder(
  user: string,
  storeId: string,
  attempt: OrderIdentity,
  signal?: AbortSignal,
  verifyAttempt = false
) {
  let orderId = attempt.orderId;
  if (!orderId || verifyAttempt) {
    // A lost POST reply may still have reserved stock. Recover the original order before
    // deciding whether to resume it. A concurrent request can still be in flight on a 404.
    const found = await lookupAttempt(user, storeId, attempt.attemptId, signal);
    if (!found) return undefined;
    if ('conflictOrderId' in found) {
      if (orderId || attempt.intent) throw new Unlinked();
      throw new CheckoutConflict(found.conflictOrderId);
    }
    if (orderId && orderId !== found.orderId)
      throw new PaymentOutcomeError('Order does not match this checkout.');
    orderId = found.orderId;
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
export function receipt({ id, referenceId, storeName }: OrderResponse): Receipt {
  return { id, referenceId, storeName };
}
export function canSettle(order: OrderResponse) {
  return [
    'PLACED',
    'CONFIRMED',
    'PROCESSING',
    'PACKED',
    'IN_TRANSIT',
    'DELIVERED',
    'COMPLETED',
  ].includes(order.status);
}
export async function reconcile(
  access: CheckoutAccess,
  attempt: Attempt | undefined,
  order: OrderResponse
): Promise<Verification> {
  const { cart, user, check, confirm } = access;
  check();
  const status = order.payment.status;
  if (['REFUNDED', 'PARTIALLY_REFUNDED'].includes(order.status)) return { kind: 'review' };
  if (status === 'CANCELLED') {
    if (attempt && order.status === 'CANCELLED') {
      await confirm();
      check();
      retire(user, order.storeId, attempt);
    }
    return { kind: 'cancelled' };
  }
  if (status === 'FAILED') return { kind: 'failed' };
  if (!canSettle(order)) return { kind: 'review' };
  if (['PENDING', 'PROCESSING', 'INITIATED'].includes(status))
    return { kind: 'pending', order: receipt(order) };
  if (status !== 'PAID' || !order.payment.providerPaymentId) return { kind: 'review' };
  await confirm();
  if (!attempt) return { kind: 'paid', order: receipt(order) };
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
        let link: ReturnType<typeof linkedAttempt> | undefined;
        try {
          link = linkedAttempt(user, intent);
        } catch (error) {
          if (!(error instanceof Unlinked) || !expectedOrderId) throw error;
        }
        if (link && expectedOrderId && link.attempt.orderId !== expectedOrderId)
          return { kind: 'unlinked' };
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
          let order: OrderResponse | undefined;
          if (link) order = await readOrder(user, link.storeId, link.attempt, signal);
          else if (expectedOrderId) order = await readOwnedOrder(access, expectedOrderId, signal);
          check();
          if (!order || order.payment.providerPaymentId !== intent) return { kind: 'unlinked' };
          const result = await reconcile(access, link?.attempt, order);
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
