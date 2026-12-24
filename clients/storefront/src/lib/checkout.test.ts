import { confirmPurchase, paymentIsCurrent } from './payment-approval';
import { createHash } from 'node:crypto';
import { cancelCheckout } from './cancel-checkout';
import {
  correctShipping,
  inspectRecovery,
  resumeCheckout,
  finishEarlierCheckout,
} from './order-recovery';
import { guestSnapshot, transferGuest } from './guest-transfer';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { prepareCheckout, verifyPurchase } from './checkout';
import { ApiError } from '@ecomsaas/api-client';
import { createCartStore, type StoreGroup } from './cart-store';
const { post, get, getUser } = vi.hoisted(() => ({
  post: vi.fn(),
  get: vi.fn(),
  getUser: vi.fn(),
}));
vi.mock('./api-client', async () => ({
  api: { post, get },
  checkoutClient: () => ({ post, get }),
  ApiError: (await import('@ecomsaas/api-client')).ApiError,
}));
vi.mock('./supabase/client', () => ({
  createClient: () => ({ auth: { getUser } }),
}));
let live: StoreGroup[];
let cart: ReturnType<typeof createCartStore>;
const group = (storeId: string, currency = 'CAD'): StoreGroup => ({
  storeId,
  storeName: storeId,
  storeSlug: storeId,
  items: [
    {
      productId: storeId,
      storeId,
      productName: 'Tea',
      productSlug: 'tea',
      storeName: storeId,
      storeSlug: storeId,
      quantity: 2,
      price: { amount: '100', currency },
    },
  ],
});
const shipping = {
  fullName: 'New Recipient',
  street: 'Example',
  city: 'City',
  state: 'NS',
  postalCode: 'A1A 1A1',
  country: 'CA',
};
const session = {
  orderId: 'first',
  paymentIntentId: 'one',
  providerData: { clientSecret: 'example' },
};
const order = (status = 'PENDING', state = status === 'PAID' ? 'CONFIRMED' : 'PLACED') => ({
  userId: 'buyer',
  storeId: 'a',
  id: 'first',
  referenceId: 'ORD-1',
  status: state,
  payment: { method: 'STRIPE', provider: 'stripe', providerPaymentId: 'one', status },
  items: [{ productId: 'a', quantity: 2 }],
});
function pendingOrder(items = order().items) {
  const address = {
    street: shipping.street,
    city: shipping.city,
    province: shipping.state,
    country: shipping.country,
    postalCode: shipping.postalCode,
  };
  const fulfillment = { type: 'SHIPPING', recipientName: shipping.fullName, address };
  const normalized = { items: items, payment: { method: 'STRIPE' }, fulfillment };
  const fingerprint = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  return {
    ...order(),
    fulfillment,
    metadata: { paymentSetup: 'started', fingerprint },
    total: { amount: '200', currency: 'CAD' },
  };
}
const second = { ...session, orderId: 'second', paymentIntentId: 'two' };
describe('checkout recovery', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    live = [group('a'), group('b')];
    let tail = Promise.resolve();
    let busy = 0;
    vi.stubGlobal('navigator', {
      locks: {
        request: (
          _key: string,
          options: unknown,
          callback?: (lock: unknown) => Promise<unknown>
        ) => {
          if (callback && busy) return callback(null);
          const work = callback ?? (options as (lock: unknown) => Promise<unknown>);
          busy++;
          const result = tail
            .then(() => work({}))
            .finally(() => {
              busy--;
            });
          tail = result.then(
            () => {},
            () => {}
          );
          return result;
        },
      },
    });
    post.mockResolvedValue(session);
    get.mockResolvedValue(pendingOrder());
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (k: string, v: string) => data.set(k, v),
      removeItem: (k: string) => data.delete(k),
    });
    getUser.mockResolvedValue({ data: { user: { id: 'buyer' } } });
    cart = createCartStore({ kind: 'buyer', id: 'buyer' });
    await cart.persist.rehydrate();
    cart.setState({ items: live.flatMap((g) => g.items) });
  });
  it('checks the current role before reserving stock or transferring a guest cart', async () => {
    getUser.mockResolvedValue({
      data: {
        user: {
          id: 'buyer',
          app_metadata: { role: 'Vendor' },
          user_metadata: { role: 'Customer' },
        },
      },
    });
    await expect(prepareCheckout(cart, [group('a')], shipping)).rejects.toThrow('customer account');
    await expect(transferGuest(cart, guestSnapshot())).rejects.toThrow('customer account');
    expect(post).not.toHaveBeenCalled();
    expect(localStorage.getItem('ecom.checkout.buyer.a')).toBeNull();
  });
  it('preserves a replacement line for the same product while an old payment settles', async () => {
    cart.getState().clearCart();
    const item = group('a').items[0]!;
    cart.getState().addItem(item);
    await prepareCheckout(cart, cart.getState().groupedByStore(), shipping);
    const tab = createCartStore(cart.scope);
    await tab.persist.rehydrate();
    tab.getState().removeItem('a');
    tab.getState().addItem(item);
    get.mockResolvedValue({ ...order('PAID'), items: [{ productId: 'a', quantity: 1 }] });
    expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'paid' });
    expect(cart.getState().totalItems()).toBe(1);
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('validates every store before making a payment request', async () => {
    const mixed = group('b');
    mixed.items.push(...group('b', 'USD').items);
    await expect(prepareCheckout(cart, [group('a'), mixed], shipping)).rejects.toThrow('currency');
    expect(post).not.toHaveBeenCalled();
  });
  it('retains both keys when the second store fails and reads the shared provider data', async () => {
    post
      .mockResolvedValueOnce(session)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(session);
    const groups = [group('a'), group('b')];
    await expect(prepareCheckout(cart, groups, shipping)).rejects.toThrow('offline');
    get.mockResolvedValueOnce(pendingOrder()).mockRejectedValueOnce(new ApiError(404, 'missing'));
    post.mockResolvedValueOnce(session).mockResolvedValueOnce(second);
    const result = await prepareCheckout(cart, groups, shipping);
    expect(result.sessions[0]?.clientSecret).toBe('example');
    expect(post.mock.calls[2]?.[1]).toEqual(post.mock.calls[0]?.[1]);
    expect(post.mock.calls[3]?.[1]).toEqual(post.mock.calls[1]?.[1]);
    expect(post.mock.calls[0]?.[1].fulfillment.recipientName).toBe('New Recipient');
  });
  it.each([new TypeError('offline'), new ApiError(408, 'timeout'), new ApiError(504, 'timeout')])(
    'defers a later lost response and never retries the paid store',
    async (failure) => {
      post.mockResolvedValueOnce(session).mockRejectedValueOnce(failure);
      const result = await prepareCheckout(cart, live, shipping);
      expect(result.deferred).toBe(true);
      expect(result.sessions.map((s) => s.orderId)).toEqual(['first']);
      const attempt = post.mock.calls[1]![1].attemptId;
      get.mockResolvedValueOnce(order('PAID'));
      expect((await verifyPurchase(cart, 'one')).kind).toBe('paid');
      get.mockRejectedValueOnce(new ApiError(404, 'missing'));
      post.mockResolvedValueOnce(second);
      await prepareCheckout(cart, cart.getState().groupedByStore(), shipping);
      expect(post).toHaveBeenCalledTimes(3);
      expect(post.mock.calls[2]![1].attemptId).toBe(attempt);
      expect(post.mock.calls[2]![0]).toBe('/api/v1/stores/b/checkout');
    }
  );
  it('stops at an address mismatch before placing anything else', async () => {
    await prepareCheckout(cart, [group('a')], shipping);
    await expect(
      prepareCheckout(cart, [group('b'), group('a')], { ...shipping, city: 'Elsewhere' })
    ).rejects.toThrow('Shipping differs');
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('keeps ready sessions payable if a later store is throttled', async () => {
    post.mockResolvedValueOnce(session).mockRejectedValueOnce(new ApiError(429, 'Wait'));
    const ready = await prepareCheckout(cart, live, shipping);
    expect(ready.deferred).toBe(true);
    expect(ready.sessions.map((s) => s.orderId)).toEqual(['first']);
    get.mockResolvedValue(order('PAID'));
    expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'paid' });
    live = [group('b')];
    post.mockResolvedValueOnce(second);
    const remaining = await prepareCheckout(cart, live, shipping);
    expect(remaining.deferred).toBe(false);
    expect(remaining.sessions.map((s) => s.orderId)).toEqual(['second']);
    expect(post).toHaveBeenCalledTimes(3);
  });
  it('checks identity and payment and consumes only confirmed quantities once', async () => {
    expect(await verifyPurchase(cart, 'unrelated')).toMatchObject({ kind: 'unlinked' });
    post.mockResolvedValue(session);
    await prepareCheckout(cart, [group('a')], shipping);
    get
      .mockResolvedValueOnce({ ...order('PAID'), userId: 'other' })
      .mockResolvedValue(order('PAID'));
    expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'review' });
    expect(cart.getState().totalItems()).toBe(4);
    cart.getState().updateQuantity('a', 3);
    expect(await verifyPurchase(cart, 'one')).toMatchObject({
      kind: 'paid',
      order: { id: 'first', referenceId: 'ORD-1' },
    });
    expect(cart.getState().items.map((i) => i.quantity)).toEqual([1, 2]);
    expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'unlinked' });
    expect(cart.getState().getItemQuantity('a')).toBe(1);
  });
  it.each(['REVIEW_REQUIRED', 'CANCELLED', 'FAILED'])(
    'keeps the basket when payment is %s',
    async (status) => {
      post.mockResolvedValue(session);
      await prepareCheckout(cart, [group('a')], shipping);
      get.mockResolvedValue(order(status));
      expect(await verifyPurchase(cart, 'one')).toMatchObject({
        kind: status === 'REVIEW_REQUIRED' ? 'review' : status.toLowerCase(),
      });
      expect(cart.getState().totalItems()).toBe(4);
    }
  );
  it('allows a fresh attempt only after a verified terminal cancellation', async () => {
    await prepareCheckout(cart, [group('a')], shipping);
    get.mockResolvedValueOnce(order('CANCELLED'));
    await expect(prepareCheckout(cart, [group('a')], shipping)).rejects.toThrow('cancelled');
    expect(post).toHaveBeenCalledTimes(1);
    get.mockResolvedValueOnce(order('CANCELLED', 'CANCELLED'));
    post.mockResolvedValueOnce(second);
    await prepareCheckout(cart, [group('a')], shipping);
    expect(post.mock.calls[0]?.[1].attemptId).not.toEqual(post.mock.calls[1]?.[1].attemptId);
    expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'unlinked' });
    expect(cart.getState().totalItems()).toBe(4);
  });
  it.each([400, 404, 409])(
    'allows an edit after a first request rejected before placement (%s)',
    async (status) => {
      post.mockRejectedValueOnce(new ApiError(status, 'Invalid product'));
      const basket = group('a');
      live = [basket];
      await expect(prepareCheckout(cart, live, shipping)).rejects.toThrow('Invalid product');
      basket.items[0]!.quantity++;
      cart.getState().updateQuantity('a', 3);
      await prepareCheckout(cart, live, shipping);
      expect(get).not.toHaveBeenCalled();
      expect(post.mock.calls[0]?.[1].attemptId).not.toEqual(post.mock.calls[1]?.[1].attemptId);
    }
  );
  it('holds a changed cart during an uncertain setup, then consumes a delayed payment without placing more items', async () => {
    const basket = group('a');
    live = [basket];
    post.mockRejectedValueOnce(new Error('timeout'));
    await expect(prepareCheckout(cart, live, shipping)).rejects.toThrow('timeout');
    basket.items[0]!.quantity++;
    cart.getState().updateQuantity('a', 3);
    get.mockRejectedValueOnce(new ApiError(404, 'not yet visible'));
    await expect(prepareCheckout(cart, live, shipping)).rejects.toThrow('earlier checkout');
    expect(get).toHaveBeenCalledWith(
      '/api/v1/stores/a/checkout/' + post.mock.calls[0]?.[1].attemptId,
      { cache: 'no-store' }
    );
    get.mockResolvedValueOnce({ orderId: 'first' }).mockResolvedValueOnce(order('PAID'));
    await expect(prepareCheckout(cart, live, shipping)).rejects.toThrow('remaining items');
    expect(post).toHaveBeenCalledTimes(1);
    expect(cart.getState().getItemQuantity('a')).toBe(1);
  });
  it('blocks replacing an existing intent for an edited basket and verifies the old receipt', async () => {
    const basket = group('a');
    live = [basket];
    await prepareCheckout(cart, live, shipping);
    basket.items[0]!.quantity++;
    cart.getState().updateQuantity('a', 3);
    await expect(prepareCheckout(cart, live, shipping)).rejects.toThrow('earlier checkout');
    get.mockResolvedValueOnce(order('PAID'));
    expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'paid' });
    expect(post).toHaveBeenCalledTimes(1);
    expect(cart.getState().getItemQuantity('a')).toBe(1);
  });
  it('serializes tabs and prevents stale cart resubmission after another tab paid', async () => {
    const groups = [group('a')];
    await Promise.all([
      prepareCheckout(cart, groups, shipping),
      prepareCheckout(cart, groups, shipping),
    ]);
    expect(post.mock.calls[0]?.[1].attemptId).toEqual(post.mock.calls[1]?.[1].attemptId);
    get.mockResolvedValue(order('PAID'));
    expect(await Promise.all([verifyPurchase(cart, 'one'), verifyPurchase(cart, 'one')])).toEqual([
      { kind: 'paid', order: { id: 'first', referenceId: 'ORD-1' } },
      { kind: 'unlinked' },
    ]);
    expect(cart.getState().getItemQuantity('a')).toBe(0);
    live = [];
    await expect(prepareCheckout(cart, groups, shipping)).rejects.toThrow('another tab');
    expect(post).toHaveBeenCalledTimes(2);
  });
  it('reconciles an earlier paid store before submitting the remaining store', async () => {
    await prepareCheckout(cart, [group('a')], shipping);
    get.mockResolvedValueOnce(order('PAID'));
    post.mockResolvedValueOnce(second);
    const result = await prepareCheckout(cart, live, shipping);
    expect(result.paid).toEqual([{ id: 'first', referenceId: 'ORD-1' }]);
    expect(result.sessions.map((s) => s.orderId)).toEqual(['second']);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it.each([400, 401, 403, 404, 429, 500])('checks status only after HTTP %i', async (status) => {
    await prepareCheckout(cart, [group('a')], shipping);
    get
      .mockRejectedValueOnce(new ApiError(status, 'unavailable'))
      .mockResolvedValueOnce(order('PAID'));
    expect(await verifyPurchase(cart, 'one')).toMatchObject({
      kind: status === 401 ? 'signIn' : 'unavailable',
    });
    expect(cart.getState().totalItems()).toBe(4);
    expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'paid' });
    expect(post).toHaveBeenCalledTimes(1);
  });
  it.each(['PARTIALLY_PAID', 'REFUNDED', 'UNKNOWN', 'PARTIALLY_REFUNDED'])(
    'keeps %s for review',
    async (status) => {
      await prepareCheckout(cart, [group('a')], shipping);
      get.mockResolvedValue(order(status));
      expect(await verifyPurchase(cart, 'one')).toEqual({ kind: 'review' });
      expect(get).toHaveBeenCalledTimes(1);
      expect(cart.getState().totalItems()).toBe(4);
    }
  );
  it('checks basket, provider and aggregated quantities against the saved receipt', async () => {
    await prepareCheckout(cart, [group('a')], shipping);
    const paid = order('PAID');
    for (const invalid of [
      { items: [{ productId: 'a', quantity: 1 }] },
      { items: [{ productId: 'b', quantity: 2 }] },
      { payment: { ...paid.payment, provider: 'other' } },
      { id: 'wrong' },
      { storeId: 'b' },
    ]) {
      get.mockResolvedValueOnce({ ...paid, ...invalid });
      expect(await verifyPurchase(cart, 'one')).toEqual({ kind: 'review' });
    }
    get.mockResolvedValue({ ...paid, items: Array(2).fill({ productId: 'a', quantity: 1 }) });
    expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'paid' });
    expect(cart.getState().totalItems()).toBe(2);
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('stops a delayed read after a switch away and back, then lets the original buyer recover', async () => {
    await prepareCheckout(cart, [group('a')], shipping);
    const fresh = createCartStore({ kind: 'buyer', id: 'buyer' });
    get
      .mockImplementationOnce(async () => {
        cart.dispose();
        return order('PAID');
      })
      .mockResolvedValue(order('PAID'));
    expect(await verifyPurchase(cart, 'one')).toEqual({ kind: 'aborted' });
    await fresh.persist.rehydrate();
    expect(fresh.getState().totalItems()).toBe(4);
    expect(await verifyPurchase(fresh, 'one')).toMatchObject({ kind: 'paid' });
    expect(fresh.getState().totalItems()).toBe(2);
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('refuses guest checkout and rechecks the buyer before placement', async () => {
    await expect(
      prepareCheckout(createCartStore({ kind: 'guest' }), live, shipping)
    ).rejects.toThrow();
    getUser
      .mockResolvedValueOnce({ data: { user: { id: 'buyer' } } })
      .mockResolvedValue({ data: { user: { id: 'other' } } });
    await expect(prepareCheckout(cart, live, shipping)).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
    expect(cart.getState().totalItems()).toBe(4);
  });
  it('bounds polling to pending states and never re-submits', async () => {
    await prepareCheckout(cart, [group('a')], shipping);
    vi.useFakeTimers();
    try {
      get.mockResolvedValue(order('PROCESSING'));
      const poll = verifyPurchase(cart, 'one');
      await vi.runAllTimersAsync();
      expect(await poll).toMatchObject({ kind: 'pending', order: { referenceId: 'ORD-1' } });
      expect(get).toHaveBeenCalledTimes(4);
      get.mockResolvedValue(order('PAID'));
      expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'paid' });
      expect(post).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it('deducts once when cleanup fails and the same product is added in another tab', async () => {
    await prepareCheckout(cart, [group('a')], shipping);
    get.mockResolvedValue(order('PAID'));
    vi.spyOn(localStorage, 'removeItem').mockImplementationOnce(() => {
      throw Error('blocked');
    });
    expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'unavailable' });
    const other = createCartStore(cart.scope);
    await other.persist.rehydrate();
    expect(other.getState().totalItems()).toBe(2);
    other.getState().addItem(group('a').items[0]!, 3);
    expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'paid' });
    expect(cart.getState().getItemQuantity('a')).toBe(3);
    expect(cart.getState().receipts).toEqual([]);
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('preserves the attempt on failed persistence and abort', async () => {
    await prepareCheckout(cart, [group('a')], shipping);
    get.mockResolvedValue(order('PAID'));
    expect(await verifyPurchase(cart, 'one', AbortSignal.abort())).toEqual({ kind: 'aborted' });
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
      throw Error('quota');
    });
    expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'unavailable' });
    const fresh = createCartStore(cart.scope);
    await fresh.persist.rehydrate();
    expect(fresh.getState().totalItems()).toBe(4);
    expect(await verifyPurchase(fresh, 'one')).toMatchObject({ kind: 'paid' });
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('keeps legacy evidence and malformed attempts away from current items', async () => {
    await prepareCheckout(cart, [group('a')], shipping);
    const key = 'ecom.checkout.buyer.a';
    const saved = JSON.parse(localStorage.getItem(key)!);
    delete saved.cartVersion;
    localStorage.setItem(key, JSON.stringify(saved));
    get.mockResolvedValue(order('PAID'));
    expect(await verifyPurchase(cart, 'one')).toEqual({ kind: 'unlinked' });
    localStorage.setItem(key, '{');
    expect(await verifyPurchase(cart, 'one')).toEqual({ kind: 'unlinked' });
    expect(cart.getState().totalItems()).toBe(4);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('recovers an interrupted guest transfer without copying items twice', async () => {
    const guest = createCartStore({ kind: 'guest' });
    await guest.persist.rehydrate();
    guest.getState().addItem(group('a').items[0]!);
    const snapshot = guestSnapshot();
    cart.getState().clearCart();
    vi.spyOn(localStorage, 'removeItem').mockImplementationOnce(() => {
      throw new Error('interrupted');
    });
    await expect(transferGuest(cart, snapshot)).rejects.toThrow();
    expect(cart.getState().totalItems()).toBe(1);
    cart.getState().clearCart();
    await transferGuest(cart, guestSnapshot());
    expect(guestSnapshot().items).toEqual([]);
    expect(cart.getState().totalItems()).toBe(0);
    expect(cart.getState().receipts).toEqual([]);
    await expect(transferGuest(cart, snapshot)).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
  });
  it('keeps guest items if the destination is occupied, has an unresolved attempt or cannot be saved', async () => {
    const guest = createCartStore({ kind: 'guest' });
    await guest.persist.rehydrate();
    guest.getState().addItem(group('a').items[0]!);
    const snapshot = guestSnapshot();
    await expect(transferGuest(cart, snapshot)).rejects.toThrow('separate');
    await prepareCheckout(cart, [group('a')], shipping);
    cart.getState().clearCart();
    await expect(transferGuest(cart, snapshot)).rejects.toThrow('separate');
    localStorage.removeItem('ecom.checkout.buyer.a');
    const save = localStorage.setItem.bind(localStorage);
    vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
      if (k === cart.key) throw Error('quota');
      save(k, v);
    });
    await expect(transferGuest(cart, snapshot)).rejects.toThrow();
    expect(guestSnapshot()).toEqual(snapshot);
    expect(cart.getState().items).toEqual([]);
  });
  it('prevents duplicate moves in simultaneous tabs', async () => {
    const guest = createCartStore({ kind: 'guest' });
    await guest.persist.rehydrate();
    guest.getState().addItem(group('a').items[0]!);
    cart.getState().clearCart();
    const snapshot = guestSnapshot();
    const other = createCartStore(cart.scope);
    const moved = await Promise.allSettled([
      transferGuest(cart, snapshot),
      transferGuest(other, snapshot),
    ]);
    expect(moved.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(guestSnapshot().items).toEqual([]);
    expect(other.getState().totalItems()).toBe(1);
  });
  it('does not expose shipping details or client secrets in browser storage', async () => {
    const writes = vi.spyOn(localStorage, 'setItem');
    await prepareCheckout(cart, [group('a')], shipping);
    for (const [, raw] of writes.mock.calls)
      for (const value of [
        ...Object.values(shipping).filter((v) => v.length > 3),
        session.providerData.clientSecret,
      ])
        expect(raw.includes(value)).toBe(false);
    expect(post.mock.calls[0]?.[1].fulfillment.address.province).toBe('NS');
  });
  it('stops for unavailable locks and unauthenticated buyers', async () => {
    getUser.mockResolvedValueOnce({ data: { user: null } });
    expect(await verifyPurchase(cart, 'one')).toEqual({ kind: 'signIn' });
    vi.stubGlobal('navigator', {});
    expect(await verifyPurchase(cart, 'one')).toEqual({ kind: 'unavailable' });
    await expect(prepareCheckout(cart, live, shipping)).rejects.toThrow('Web Locks');
    expect(post).not.toHaveBeenCalled();
  });
  it('rejects a switch during hydration before a checkout POST', async () => {
    vi.spyOn(cart.persist, 'rehydrate').mockImplementationOnce(async () => {
      await Promise.resolve();
      cart.dispose();
    });
    await expect(prepareCheckout(cart, live, shipping)).rejects.toThrow();
    expect(post).not.toHaveBeenCalled();
  });
  it('returns a verified reference on an already paid session', async () => {
    post.mockResolvedValueOnce({ ...session, paid: true });
    get.mockResolvedValue(order('PAID'));
    const result = await prepareCheckout(cart, [group('a')], shipping);
    expect(result.paid).toEqual([{ id: 'first', referenceId: 'ORD-1' }]);
    expect(result.sessions).toEqual([]);
    expect(cart.getState().totalItems()).toBe(2);
  });
  describe('order detail recovery', () => {
    const target = { id: 'first', storeId: 'a', referenceId: 'ORD-1' };
    async function linked() {
      await prepareCheckout(cart, [group('a')], shipping);
      const original = post.mock.calls[0]![1];
      post.mockClear();
      const stored = pendingOrder(original.items);
      get.mockResolvedValue(stored);
      post.mockResolvedValue({ ...session, ...stored.total });
      return { stored, original };
    }
    const revised = { ...shipping, city: 'New City' };
    it.each([false, true])(
      'corrects only the reviewed reservation with storage loss %s',
      async (lost) => {
        const { stored, original } = await linked();
        if (lost) {
          localStorage.removeItem('ecom.checkout.buyer.a');
          localStorage.removeItem('ecom.pending.buyer.one');
        }
        const items = cart.getState().items;
        const review = await inspectRecovery(cart, target);
        if (review.kind !== 'resume') throw Error('missing review');
        const fulfillment = {
          ...stored.fulfillment,
          address: { ...stored.fulfillment.address, city: revised.city },
        };
        const hash = createHash('sha256')
          .update(JSON.stringify({ items: original.items, payment: original.payment, fulfillment }))
          .digest('hex');
        post.mockResolvedValueOnce({ kind: 'updated', fingerprint: hash });
        const corrected = await correctShipping(cart, review, revised);
        expect(corrected).toMatchObject({
          kind: 'resume',
          shipping: revised,
          fingerprint: hash,
          intent: 'one',
        });
        expect(post).toHaveBeenCalledExactlyOnceWith(
          '/api/v1/stores/a/checkout/first/recover',
          {
            mode: 'shipping',
            amount: '200',
            currency: 'CAD',
            paymentIntentId: 'one',
            fingerprint: review.fingerprint,
            recipientName: shipping.fullName,
            address: fulfillment.address,
          },
          { signal: undefined }
        );
        expect(cart.getState().items).toEqual(items);
        expect(localStorage.getItem('ecom.checkout.buyer.a') ?? '').not.toContain(revised.city);
        get.mockResolvedValue({
          ...stored,
          fulfillment,
          metadata: { ...stored.metadata, fingerprint: hash },
        });
        await expect(resumeCheckout(cart, review)).rejects.toThrow();
        await expect(correctShipping(cart, review, revised)).rejects.toThrow();
        expect(post).toHaveBeenCalledTimes(1);
        if (corrected.kind !== 'resume') throw Error('missing correction');
        const payment = { ...session, ...stored.total };
        post.mockResolvedValueOnce(lost ? { kind: 'ready', session: payment } : payment);
        expect(await resumeCheckout(cart, corrected)).toMatchObject({
          kind: 'payment',
          fingerprint: hash,
          orderId: 'first',
          paymentIntentId: 'one',
        });
      }
    );
    it('preserves the reservation after an interrupted address save and blocks an account switch', async () => {
      await linked();
      const review = await inspectRecovery(cart, target);
      if (review.kind !== 'resume') throw Error('missing review');
      const before = localStorage.getItem('ecom.checkout.buyer.a');
      post.mockRejectedValueOnce(new TypeError('interrupted'));
      await expect(correctShipping(cart, review, revised)).rejects.toThrow();
      expect(localStorage.getItem('ecom.checkout.buyer.a')).toBe(before);
      getUser.mockResolvedValue({ data: { user: { id: 'another' } } });
      await expect(correctShipping(cart, review, revised)).rejects.toThrow();
      expect(post).toHaveBeenCalledTimes(1);
    });

    async function cancellation() {
      const { stored } = await linked();
      const snapshot = {
        ...stored.total,
        paymentIntentId: 'one',
        fingerprint: stored.metadata.fingerprint,
      };
      const signal = new AbortController().signal;
      const run = () => cancelCheckout(cart, { ...target, buyerId: 'buyer', snapshot }, signal);
      return { stored, run, snapshot, signal };
    }

    it('cancels only the reviewed reservation and leaves both carts and receipts untouched', async () => {
      const { snapshot, signal, run } = await cancellation();
      const key = 'ecom.checkout.buyer.a';
      const original = localStorage.getItem(key);
      const items = cart.getState().items;
      post.mockResolvedValue({ kind: 'cancelled' });
      expect(await run()).toBe('cancelled');
      expect(post).toHaveBeenCalledExactlyOnceWith(
        '/api/v1/stores/a/checkout/first/cancel',
        snapshot,
        { signal }
      );
      expect(cart.getState().items).toEqual(items);
      expect(localStorage.getItem(key)).toBe(original);
    });
    it('rejects a changed account, amount, intent, store, reference or fingerprint before posting', async () => {
      const { stored, run } = await cancellation();
      for (const change of [
        { userId: 'other' },
        { storeId: 'other' },
        { referenceId: 'other' },
        { total: { ...stored.total, amount: '100' } },
        { payment: { ...stored.payment, providerPaymentId: 'two' } },
        { metadata: { ...stored.metadata, fingerprint: 'b'.repeat(64) } },
      ]) {
        get.mockResolvedValueOnce({ ...stored, ...change });
        await expect(run()).rejects.toThrow();
      }
      getUser.mockResolvedValue({ data: { user: { id: 'other' } } });
      await expect(run()).rejects.toThrow();
      expect(post).not.toHaveBeenCalled();
    });
    it.each([
      ['PAID', 'CONFIRMED', 'verify'],
      ['PROCESSING', 'PLACED', 'review'],
      ['CANCELLED', 'CANCELLED', 'cancelled'],
    ])('rechecks %s before sending a cancellation', async (status, state, result) => {
      const { stored, run } = await cancellation();
      get.mockResolvedValue({ ...stored, ...order(status, state) });
      expect(await run()).toBe(result);
      expect(post).not.toHaveBeenCalled();
    });
    it('finishes an interrupted release without offering another payment', async () => {
      const { stored, run } = await cancellation();
      get.mockResolvedValue({ ...stored, ...order('CANCELLED', 'PLACED') });
      expect(await inspectRecovery(cart, target)).toEqual({ kind: 'release' });
      expect(post).not.toHaveBeenCalled();
      post.mockResolvedValue({ kind: 'cancelled' });
      expect(await run()).toBe('cancelled');
      expect(post).toHaveBeenCalledOnce();
    });
    it('does not queue a second tab or retire the attempt on a lost reply', async () => {
      const { run } = await cancellation();
      const original = localStorage.getItem('ecom.checkout.buyer.a');
      post.mockRejectedValue(new Error('connection lost'));
      const results = await Promise.allSettled([run(), run()]);
      expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected']);
      expect(post).toHaveBeenCalledOnce();
      expect(localStorage.getItem('ecom.checkout.buyer.a')).toBe(original);
    });
    async function review() {
      const state = await inspectRecovery(cart, target);
      if (state.kind !== 'resume') throw new Error('Missing resume');
      return state;
    }
    async function approval() {
      const { original, stored } = await linked();
      get.mockImplementation(async (url: string) =>
        url.includes('/checkout/') ? { orderId: target.id } : stored
      );
      const payment = {
        ...session,
        ...stored.total,
        storeId: target.storeId,
        buyerId: 'buyer',
        attemptId: original.attemptId,
        fingerprint: stored.metadata.fingerprint,
        clientSecret: session.providerData.clientSecret,
      };
      const provider = {
        id: 'one',
        status: 'requires_payment_method',
        amount: 200,
        currency: 'cad',
      };
      post.mockImplementation(async (url: string) =>
        url.endsWith('/recover')
          ? { kind: 'approved', approvalId: crypto.randomUUID() }
          : { ...session, ...stored.total }
      );
      const read = vi.fn(async () => provider);
      const submit = vi.fn(async () => ({ kind: 'submitted' as const }));
      const approve = () => confirmPurchase(cart, payment, read, submit);
      return { payment, provider, read, submit, approve, stored };
    }
    it('rechecks before approval and disables both tabs until a verified receipt', async () => {
      const { approve, payment, submit, stored } = await approval();
      expect(paymentIsCurrent(cart, payment)).toBe(true);
      const results = await Promise.all([approve(), approve()]);
      expect(results.map((r) => r.kind)).toEqual(['submitted', 'stale']);
      expect(paymentIsCurrent(cart, payment)).toBe(false);
      expect((await approve()).kind).toBe('stale');
      expect(submit).toHaveBeenCalledTimes(1);
      expect(await inspectRecovery(cart, target)).toEqual({ kind: 'verify', intent: 'one' });
      await expect(prepareCheckout(cart, [group('a')], shipping)).rejects.toThrow('My Orders');
      expect(post).toHaveBeenCalledTimes(1);
      expect(post.mock.calls[0]?.[1].mode).toBe('approve');
      get.mockRejectedValueOnce(new ApiError(503, 'offline'));
      expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'unavailable' });
      expect((await approve()).kind).toBe('stale');
      cart.getState().updateQuantity('a', 3);
      stored.payment.status = 'PAID';
      expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'paid' });
      expect(cart.getState().getItemQuantity('a')).toBe(1);
      expect(submit).toHaveBeenCalledTimes(1);
    });
    it.each([
      'paid',
      'amount',
      'currency',
      'store',
      'attempt',
      'intent',
      'address',
      'missing',
      'quantity',
      'replacement',
      'during provider read',
      'account',
      'owner',
      'processing',
      'unavailable',
    ])('closes stale payment on %s', async (change) => {
      const { approve, payment, submit, stored, read, provider } = await approval();
      const other = createCartStore(cart.scope);
      await other.persist.rehydrate();
      switch (change) {
        case 'paid':
          stored.payment.status = 'PAID';
          break;
        case 'amount':
          stored.total.amount = '100';
          break;
        case 'currency':
          stored.total.currency = 'USD';
          break;
        case 'store':
          stored.storeId = 'b';
          break;
        case 'attempt':
          payment.attemptId = 'another';
          break;
        case 'intent':
          stored.payment.providerPaymentId = 'another';
          break;
        case 'address':
          stored.fulfillment.address.city = 'Different';
          break;
        case 'missing':
          localStorage.removeItem('ecom.pending.buyer.one');
          break;
        case 'quantity':
          other.getState().updateQuantity('a', 3);
          break;
        case 'replacement':
          other.getState().removeItem('a');
          other.getState().addItem(group('a').items[0]!, 2);
          break;
        case 'during provider read':
          read.mockImplementationOnce(async () => {
            other.getState().clearCart();
            return provider;
          });
          break;
        case 'account':
          read.mockImplementationOnce(async () => {
            getUser.mockResolvedValue({ data: { user: { id: 'other' } } });
            return provider;
          });
          break;
        case 'owner':
          stored.userId = 'other';
          break;
        case 'processing':
          stored.payment.status = 'PROCESSING';
          break;
        case 'unavailable':
          get.mockRejectedValueOnce(new ApiError(503, 'offline'));
          break;
      }
      expect((await approve()).kind).toBe('stale');
      expect(submit).not.toHaveBeenCalled();
      expect(post).not.toHaveBeenCalled();
    });
    it.each([
      { status: 'succeeded' },
      { status: 'processing' },
      { status: 'requires_capture' },
      { status: 'requires_action' },
      { status: 'canceled' },
      { amount: 300 },
      { currency: 'usd' },
      { id: 'another' },
    ])('refuses nonpayable provider state %j', async (state) => {
      const { approve, provider, submit } = await approval();
      Object.assign(provider, state);
      expect((await approve()).kind).toBe('stale');
      expect(submit).not.toHaveBeenCalled();
    });
    it('keeps payment read-only and requests a cooldown when approval is throttled', async () => {
      const { approve, read, submit } = await approval();
      get.mockRejectedValueOnce(new ApiError(429, 'wait'));
      expect(await approve()).toEqual({ kind: 'throttled' });
      expect(read).not.toHaveBeenCalled();
      expect(submit).not.toHaveBeenCalled();
    });
    it('permits another explicit try after a decline but never after an unknown confirmation', async () => {
      const { payment, read, approve, submit } = await approval();
      const decline = await confirmPurchase(cart, payment, read, async () => ({
        kind: 'retry',
        message: 'Declined',
      }));
      expect(decline.kind).toBe('retry');
      expect(paymentIsCurrent(cart, payment)).toBe(true);
      submit.mockRejectedValueOnce(new TypeError('connection lost'));
      expect((await approve()).kind).toBe('uncertain');
      expect((await approve()).kind).toBe('stale');
      expect(submit).toHaveBeenCalledTimes(1);
    });
    it('accepts the same final approval for resumed checkout and ignores unrelated store edits', async () => {
      const { read, submit } = await approval();
      const reopened = await resumeCheckout(cart, await review());
      if (reopened.kind !== 'payment') throw new Error('missing payment');
      cart.getState().updateQuantity('b', 4);
      expect(await confirmPurchase(cart, reopened, read, submit)).toEqual({ kind: 'submitted' });
      expect(submit).toHaveBeenCalledTimes(1);
    });
    const key = 'ecom.checkout.buyer.a';
    const pending = 'ecom.pending.buyer.one';
    async function rejectedAttempt(lost = true) {
      const stored = pendingOrder();
      if (lost) {
        post.mockRejectedValueOnce(new ApiError(504, 'Lost reply'));
        await expect(prepareCheckout(cart, [group('a')], shipping)).rejects.toThrow(/lost/);
        get.mockRejectedValueOnce(new ApiError(404, 'Not yet recorded'));
      }
      const receipt = { conflictOrderId: target.id };
      get.mockImplementation(async (url: string) =>
        url.includes('/checkout/') ? receipt : stored
      );
      post.mockRejectedValueOnce(
        new ApiError(409, 'Already reserved', { reason: 'CHECKOUT_CONFLICT' })
      );
      await expect(prepareCheckout(cart, [group('a')], shipping)).rejects.toMatchObject({
        orderId: target.id,
      });
      const attemptId = post.mock.calls[0]![1].attemptId;
      expect(post.mock.calls.at(-1)![1].attemptId).toBe(attemptId);
      const raw = localStorage.getItem(key);
      expect(raw).toBeTruthy();
      expect(JSON.parse(raw!)).toEqual(expect.objectContaining({ attemptId }));
      expect(localStorage.getItem(pending)).toBeNull();
      post.mockClear();
      return { stored, receipt, attemptId, raw };
    }

    it.each([true, false])(
      'recovers a rejected attempt after an earlier lost response %s',
      async (lost) => {
        const { stored, attemptId, raw } = await rejectedAttempt(lost);
        const before = cart.getState().items;
        const ready = await review();
        expect(ready.attemptId).toBeUndefined();
        expect(ready.rejectedAttemptId).toBe(attemptId);
        post.mockResolvedValueOnce({ kind: 'ready', session: { ...session, ...stored.total } });
        const payment = await resumeCheckout(cart, ready);
        if (payment.kind !== 'payment') throw Error('Missing payment');
        expect(payment.attemptId).toBeUndefined();
        expect(payment.rejectedAttemptId).toBe(attemptId);
        post.mockResolvedValueOnce({ kind: 'approved', approvalId: 'approved' });
        const read = async () => ({
          id: 'one',
          status: 'requires_payment_method',
          amount: 200,
          currency: 'cad',
        });
        const submit = vi.fn(async () => ({ kind: 'submitted' as const }));
        expect(await confirmPurchase(cart, payment, read, submit)).toEqual({ kind: 'submitted' });
        expect(submit).toHaveBeenCalledOnce();
        expect(post.mock.calls.map(([path, body]) => [path, body.mode])).toEqual([
          ['/api/v1/stores/a/checkout/first/recover', 'resume'],
          ['/api/v1/stores/a/checkout/first/recover', 'approve'],
        ]);
        stored.payment.status = 'PAID';
        stored.status = 'CONFIRMED';
        expect((await verifyPurchase(cart, 'one', undefined, target.id)).kind).toBe('paid');
        await expect(prepareCheckout(cart, [group('a')], shipping)).rejects.toThrow(/My Orders/);
        expect(post).toHaveBeenCalledTimes(2);
        expect(localStorage.getItem(key)).toBe(raw);
        expect(localStorage.getItem(pending)).toBeNull();
        const resolved = await inspectRecovery(cart, { ...target, paid: true });
        if (resolved.kind !== 'conflict') throw Error('Missing resolved conflict');
        await finishEarlierCheckout(cart, resolved);
        expect(localStorage.getItem(key)).toBeNull();
        expect(cart.getState().items).toEqual(before);
        await prepareCheckout(cart, [group('a')], shipping);
        expect(post.mock.calls[2]![1].attemptId).not.toBe(attemptId);
      }
    );
    it('can retire a lost refusal after settlement without ever receiving the conflict response', async () => {
      post.mockRejectedValueOnce(new ApiError(504, 'Lost refusal'));
      await expect(prepareCheckout(cart, [group('a')], shipping)).rejects.toThrow(/lost/);
      const raw = localStorage.getItem(key);
      const before = cart.getState().items;
      const paid = { ...pendingOrder(), ...order('PAID') };
      get.mockImplementation(async (url: string) =>
        url.includes('/checkout/') ? { conflictOrderId: target.id } : paid
      );
      await expect(prepareCheckout(cart, [group('a')], shipping)).rejects.toThrow(/My Orders/);
      const result = await inspectRecovery(cart, { ...target, paid: true });
      if (result.kind !== 'conflict') throw Error('Expected a rejected attempt');
      // A changed lookup cannot turn the losing attempt into a cart receipt.
      get.mockResolvedValueOnce({ orderId: target.id });
      await expect(finishEarlierCheckout(cart, result)).rejects.toThrow();
      expect(localStorage.getItem(key)).toBe(raw);
      expect(localStorage.getItem(pending)).toBeNull();
      await finishEarlierCheckout(cart, result);
      expect(localStorage.getItem(key)).toBeNull();
      expect(post).toHaveBeenCalledOnce();
      expect(cart.getState().items).toEqual(before);
    });
    it('rechecks the exact rejected attempt and refuses a changed target before approval', async () => {
      const { receipt, stored, raw } = await rejectedAttempt();
      const ready = await review();
      receipt.conflictOrderId = 'another';
      await expect(resumeCheckout(cart, ready)).rejects.toThrow();
      expect(post).not.toHaveBeenCalled();
      receipt.conflictOrderId = target.id;
      post.mockResolvedValueOnce({ kind: 'ready', session: { ...session, ...stored.total } });
      const payment = await resumeCheckout(cart, ready);
      if (payment.kind !== 'payment') throw Error('Missing payment');
      receipt.conflictOrderId = 'another';
      const submit = vi.fn();
      expect((await confirmPurchase(cart, payment, vi.fn(), submit)).kind).toBe('stale');
      expect(submit).not.toHaveBeenCalled();
      expect(post).toHaveBeenCalledOnce();
      expect(localStorage.getItem(key)).toBe(raw);
    });
    it('requires the same buyer, store, basket and a fresh terminal result to retire a refusal', async () => {
      const { stored, raw } = await rejectedAttempt();
      stored.payment.status = 'CANCELLED';
      stored.status = 'CANCELLED';
      const cancelled = { ...target, cancelled: true };
      const result = await inspectRecovery(cart, cancelled);
      if (result.kind !== 'conflict') throw Error('Missing cancelled conflict');
      for (const mismatch of [
        { userId: 'another' },
        { storeId: 'another' },
        { items: [{ productId: 'a', quantity: 3 }] },
        { status: 'PLACED' },
        { payment: { ...stored.payment, status: 'PENDING' } },
      ]) {
        get
          .mockResolvedValueOnce({ conflictOrderId: target.id })
          .mockResolvedValueOnce({ ...stored, ...mismatch });
        await expect(finishEarlierCheckout(cart, result)).rejects.toThrow();
        expect(localStorage.getItem(key)).toBe(raw);
      }
      localStorage.setItem(pending, 'another link');
      await expect(finishEarlierCheckout(cart, result)).rejects.toThrow();
      expect(localStorage.getItem(pending)).toBe('another link');
      localStorage.removeItem(pending);
      await finishEarlierCheckout(cart, result);
      expect(localStorage.getItem(key)).toBeNull();
      expect(post).not.toHaveBeenCalled();
    });
    async function clearedStorage() {
      const state = await approval();
      localStorage.removeItem(key);
      localStorage.removeItem(pending);
      post.mockImplementation(async (_url: string, body: { mode: string }) =>
        body.mode === 'resume'
          ? { kind: 'ready', session: { ...session, ...state.stored.total } }
          : { kind: 'approved', approvalId: 'fixture-approval' }
      );
      return state;
    }
    it('resumes on another device with no checkout keys and never consumes a replacement cart', async () => {
      const { stored, read, submit } = await clearedStorage();
      cart.getState().clearCart();
      cart.getState().addItem(group('a').items[0]!, 2);
      const before = cart.getState().items;
      const ready = await review();
      expect(ready.attemptId).toBeUndefined();
      expect(ready.shipping).toEqual(shipping);
      expect(post).not.toHaveBeenCalled();
      const payment = await resumeCheckout(cart, ready);
      if (payment.kind !== 'payment') throw Error('Missing payment');
      expect(post.mock.calls[0]?.slice(0, 2)).toEqual([
        '/api/v1/stores/a/checkout/first/recover',
        {
          mode: 'resume',
          fingerprint: stored.metadata.fingerprint,
          paymentIntentId: 'one',
          ...stored.total,
        },
      ]);
      expect(await confirmPurchase(cart, payment, read, submit)).toEqual({ kind: 'submitted' });
      expect(post.mock.calls[1]?.[1].mode).toBe('approve');
      expect(post).toHaveBeenCalledTimes(2);
      expect((await confirmPurchase(cart, payment, read, submit)).kind).toBe('stale');
      expect(submit).toHaveBeenCalledTimes(1);
      stored.payment.status = 'PAID';
      expect((await verifyPurchase(cart, 'one', undefined, target.id)).kind).toBe('paid');
      expect((await verifyPurchase(cart, 'one', undefined, target.id)).kind).toBe('paid');
      expect(cart.getState().items).toEqual(before);
      expect(localStorage.getItem(key)).toBeNull();
      expect(localStorage.getItem(pending)).toBeNull();
    });
    it.each([
      'order',
      'owner',
      'intent',
      'store',
      'address',
      'fingerprint',
      'amount',
      'evidence',
      'account',
    ])('rejects a changed %s during storage-free review', async (reason) => {
      const { stored } = await clearedStorage();
      const ready = await review();
      if (reason === 'order') stored.id = 'other';
      if (reason === 'owner') stored.userId = 'other';
      if (reason === 'intent') stored.payment.providerPaymentId = 'other';
      if (reason === 'store') stored.storeId = 'b';
      if (reason === 'fingerprint') stored.metadata.fingerprint = 'different';
      if (reason === 'address') stored.fulfillment.address.street = 'different';
      if (reason === 'amount') stored.total.amount = '199';
      if (reason === 'evidence') localStorage.setItem(key, '{}');
      if (reason === 'account') getUser.mockResolvedValue({ data: { user: { id: 'other' } } });
      await expect(resumeCheckout(cart, ready)).rejects.toThrow();
      expect(post).not.toHaveBeenCalled();
    });
    it.each(['busy', 'review', 'expired', 'verify'])(
      'never opens a payment form after a %s result',
      async (kind) => {
        await clearedStorage();
        const ready = await review();
        post.mockResolvedValueOnce({ kind });
        expect(await resumeCheckout(cart, ready)).toMatchObject({ kind });
        expect(localStorage.getItem(key)).toBeNull();
      }
    );
    it('validates a return against both identifiers and the signed-in account without a checkout link', async () => {
      const { stored } = await clearedStorage();
      stored.payment.status = 'PAID';
      for (const [intent, id] of [
        ['other', 'first'],
        ['one', 'other'],
        ['one', undefined],
      ] as const) {
        expect((await verifyPurchase(cart, intent, undefined, id)).kind).toBe('unlinked');
      }
      stored.userId = 'other';
      expect((await verifyPurchase(cart, 'one', undefined, 'first')).kind).toBe('unlinked');
      expect(cart.getState().totalItems()).toBe(4);
      expect(post).not.toHaveBeenCalled();
    });
    it('rechecks an interrupted confirmation after the cooldown without paying automatically', async () => {
      const { approve, submit, stored } = await approval();
      submit.mockRejectedValueOnce(new Error('lost response'));
      expect((await approve()).kind).toBe('uncertain');
      expect((await inspectRecovery(cart, target)).kind).toBe('verify');
      const marker = JSON.parse(localStorage.getItem(key)!);
      localStorage.setItem(key, JSON.stringify({ ...marker, confirmingAt: Date.now() - 121000 }));
      const ready = await review();
      post.mockResolvedValueOnce({ kind: 'busy' });
      expect((await correctShipping(cart, ready, revised)).kind).toBe('busy');
      expect(JSON.parse(localStorage.getItem(key)!).confirming).toBe(true);
      post.mockResolvedValueOnce({ kind: 'busy' });
      expect((await resumeCheckout(cart, ready)).kind).toBe('busy');
      expect(JSON.parse(localStorage.getItem(key)!).confirming).toBe(true);
      post.mockResolvedValueOnce({ kind: 'ready', session: { ...session, ...stored.total } });
      expect((await resumeCheckout(cart, ready)).kind).toBe('payment');
      expect(JSON.parse(localStorage.getItem(key)!).confirming).toBeUndefined();
      expect(submit).toHaveBeenCalledTimes(1);
    });
    it.each(['busy', 'timeout', 'account', 'changed cart'])(
      'blocks final approval on %s after provider checks',
      async (reason) => {
        const { approve, submit } = await approval();
        post.mockImplementationOnce(async () => {
          if (reason === 'busy') return { kind: 'busy' };
          if (reason === 'timeout') throw new Error('lost response');
          if (reason === 'account') getUser.mockResolvedValue({ data: { user: { id: 'other' } } });
          if (reason === 'changed cart') cart.getState().clearCart();
          return { kind: 'approved', approvalId: 'fixture-approval' };
        });
        expect((await approve()).kind).toBe(reason === 'busy' ? 'busy' : 'stale');
        expect(submit).not.toHaveBeenCalled();
      }
    );
    function interrupt(stage: 'reply' | 'index' | 'legacy') {
      const record = JSON.parse(localStorage.getItem(key)!);
      if (stage === 'legacy') {
        delete record.cartVersion;
        delete record.lineIds;
      } else {
        localStorage.removeItem(pending);
        if (stage === 'reply') {
          delete record.orderId;
          delete record.intent;
        }
      }
      localStorage.setItem(key, JSON.stringify(record));
      return record;
    }
    it.each(['reply', 'index'] as const)(
      'recovers a lost %s from the owned attempt after reload, without a placement',
      async (stage) => {
        const { original } = await linked();
        interrupt(stage);
        const fresh = createCartStore(cart.scope);
        await fresh.persist.rehydrate();
        get.mockResolvedValueOnce({ orderId: target.id });
        const state = await inspectRecovery(fresh, target);
        expect(state.kind).toBe('resume');
        expect(get).toHaveBeenCalledTimes(2); // Attempt lookup plus exactly one order read.
        expect(get.mock.calls[0]?.[0]).toBe('/api/v1/stores/a/checkout/' + original.attemptId);
        expect(post).not.toHaveBeenCalled();
        expect(JSON.parse(localStorage.getItem(pending)!)).toEqual({
          storeId: 'a',
          attemptId: original.attemptId,
          orderId: target.id,
        });
        if (state.kind !== 'resume') throw Error('missing recovery');
        await resumeCheckout(fresh, state);
        expect(post).toHaveBeenCalledTimes(1);
        expect(post.mock.calls[0]?.[0]).toBe('/api/v1/stores/a/checkout/first/resume');
        expect(post.mock.calls[0]?.[1]).toEqual(original);
      }
    );
    it('repairs an interrupted paid receipt even with new items, then deducts only once', async () => {
      const { stored } = await linked();
      interrupt('reply');
      cart.getState().updateQuantity('a', 3);
      stored.payment.status = 'PAID';
      get.mockResolvedValueOnce({ orderId: target.id });
      expect(await inspectRecovery(cart, { ...target, paid: true })).toEqual({
        kind: 'verify',
        intent: 'one',
      });
      expect(cart.getState().getItemQuantity('a')).toBe(3);
      expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'paid' });
      expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'unlinked' });
      expect(cart.getState().getItemQuantity('a')).toBe(1);
      expect(post).not.toHaveBeenCalled();
    });
    it.each([
      'owner',
      'id',
      'address',
      'no intent',
      'other link',
      'changed cart',
      'during read',
      'unavailable',
      'not found',
    ])('preserves interrupted evidence on %s', async (failure) => {
      const { stored } = await linked();
      interrupt('reply');
      const saved = localStorage.getItem(key);
      if (failure === 'owner') stored.userId = 'different';
      if (failure === 'address') stored.fulfillment.address.street = 'Different street';
      if (failure === 'no intent') stored.payment.providerPaymentId = '';
      if (failure === 'other link') localStorage.setItem(pending, '{"orderId":"other"}');
      if (failure === 'changed cart') cart.getState().updateQuantity('a', 3);
      const before = localStorage.getItem(pending);
      get.mockImplementationOnce(async () => {
        if (failure === 'during read') cart.dispose();
        if (failure === 'unavailable' || failure === 'not found')
          throw new ApiError(failure === 'unavailable' ? 503 : 404, 'wait');
        return { orderId: failure === 'id' ? 'other' : target.id };
      });
      await expect(inspectRecovery(cart, target)).rejects.toThrow();
      expect(localStorage.getItem(key)).toBe(saved);
      expect(localStorage.getItem(pending)).toBe(before);
      expect(post).not.toHaveBeenCalled();
    });
    it.each(['PAID', 'CANCELLED'])(
      'uses the verified %s state for older checkout links when the page is still pending',
      async (status) => {
        const { stored } = await linked();
        interrupt('legacy');
        stored.payment.status = status;
        stored.status = status === 'PAID' ? 'CONFIRMED' : 'CANCELLED';
        get.mockImplementation(async (url: string) =>
          url.includes('/checkout/') ? { orderId: target.id } : stored
        );
        const result = await inspectRecovery(cart, { ...target, paid: false, cancelled: false });
        expect(result).toMatchObject({
          kind: 'legacy',
          paid: status === 'PAID',
          cancelled: status === 'CANCELLED',
        });
        if (result.kind !== 'legacy') throw Error('Missing legacy link');
        // A different terminal result must not retire the verified link.
        stored.payment.status = status === 'PAID' ? 'CANCELLED' : 'PAID';
        stored.status = status === 'PAID' ? 'CANCELLED' : 'CONFIRMED';
        await expect(finishEarlierCheckout(cart, result)).rejects.toThrow();
        expect(localStorage.getItem(key)).toBeTruthy();
        expect(localStorage.getItem(pending)).toBeTruthy();
        expect(post).not.toHaveBeenCalled();
      }
    );
    it('retires an older verified payment only on request and never subtracts from the new cart', async () => {
      const { stored } = await linked();
      interrupt('legacy');
      stored.payment.status = 'PAID';
      get.mockImplementation(async (url: string) =>
        url.includes('/checkout/') ? { orderId: target.id } : stored
      );
      const result = await inspectRecovery(cart, { ...target, paid: true });
      expect(result.kind).toBe('legacy');
      expect(localStorage.getItem(key)).toBeTruthy();
      expect(cart.getState().totalItems()).toBe(4);
      if (result.kind !== 'legacy') throw Error('missing legacy');
      await finishEarlierCheckout(cart, result);
      expect(localStorage.getItem(key)).toBeNull();
      expect(localStorage.getItem(pending)).toBeNull();
      expect(post).not.toHaveBeenCalled();
      expect(cart.getState().totalItems()).toBe(4);
      post.mockResolvedValueOnce(second);
      await prepareCheckout(cart, [group('a')], shipping);
      expect(post).toHaveBeenCalledTimes(1);
    });
    it.each(['PENDING', 'FAILED', 'REVIEW_REQUIRED', 'PROCESSING'])(
      'never forgets a legacy %s order on stale evidence',
      async (status) => {
        const { stored } = await linked();
        interrupt('legacy');
        stored.payment.status = 'PAID';
        get.mockImplementation(async (url: string) =>
          url.includes('/checkout/') ? { orderId: target.id } : stored
        );
        const result = await inspectRecovery(cart, { ...target, paid: true });
        if (result.kind !== 'legacy') throw Error('missing legacy');
        stored.payment.status = status;
        await expect(finishEarlierCheckout(cart, result)).rejects.toThrow();
        expect(localStorage.getItem(key)).toBeTruthy();
        expect(localStorage.getItem(pending)).toBeTruthy();
        expect(cart.getState().totalItems()).toBe(4);
        expect(post).not.toHaveBeenCalled();
      }
    );
    it('shows guidance after an interrupted placement without exposing a raw browser error', async () => {
      post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await expect(prepareCheckout(cart, [group('a')], shipping)).rejects.toThrow('My Orders');
      expect(localStorage.getItem(key)).toBeTruthy();
    });
    it('can retire only a conclusively cancelled old order, and refuses an intervening replacement', async () => {
      const { stored } = await linked();
      const current = localStorage.getItem(key)!;
      const legacy = interrupt('legacy');
      stored.payment.status = 'CANCELLED';
      stored.status = 'CANCELLED';
      get.mockImplementation(async (url: string) =>
        url.includes('/checkout/') ? { orderId: target.id } : stored
      );
      const review = await inspectRecovery(cart, { ...target, cancelled: true });
      if (review.kind !== 'legacy') throw Error('Expected a verified legacy order');
      localStorage.setItem(key, current);
      await expect(finishEarlierCheckout(cart, review)).rejects.toThrow();
      expect(localStorage.getItem(key)).toBe(current);
      localStorage.setItem(key, JSON.stringify(legacy));
      await finishEarlierCheckout(cart, review);
      expect(localStorage.getItem(key)).toBeNull();
      expect(cart.getState().totalItems()).toBe(4);
      expect(post).not.toHaveBeenCalled();
    });
    it('opens the original single store and exactly replays its request on explicit approval', async () => {
      const { original } = await linked();
      const ready = await review();
      expect(ready.shipping).toEqual(shipping);
      expect(post).not.toHaveBeenCalled();
      const result = await resumeCheckout(cart, ready);
      expect(result).toMatchObject({ kind: 'payment', intent: 'one', clientSecret: 'example' });
      expect(post).toHaveBeenCalledTimes(1);
      expect(post.mock.calls[0]?.[0]).toBe('/api/v1/stores/a/checkout/first/resume');
      expect(JSON.stringify(post.mock.calls[0]?.[1])).toBe(JSON.stringify(original));
      expect(cart.getState().totalItems()).toBe(4);
    });
    it.each(['ecom.checkout.buyer.a', 'ecom.pending.buyer.one'])(
      'stops when %s disappears during review',
      async (key) => {
        await linked();
        const ready = await review();
        localStorage.removeItem(key);
        await expect(resumeCheckout(cart, ready)).rejects.toThrow();
        expect(post).not.toHaveBeenCalled();
      }
    );
    it.each([
      'basket',
      'buyer',
      'replace',
      'intent',
      'fulfillment',
      'unknown',
      'cash',
      'fingerprint',
      'amount',
      'stale id',
    ])('blocks a changed %s between review and resume', async (change) => {
      const { stored } = await linked();
      const ready = await review();
      switch (change) {
        case 'basket':
          cart.getState().updateQuantity('a', 3);
          break;
        case 'buyer':
          getUser.mockResolvedValue({ data: { user: { id: 'another' } } });
          break;
        case 'replace':
          cart.getState().removeItem('a');
          cart.getState().addItem(group('a').items[0]!, 2);
          break;
        case 'intent':
          stored.payment.providerPaymentId = 'other';
          break;
        case 'fulfillment':
          stored.fulfillment.address.city = 'Edited';
          break;
        case 'unknown':
          stored.payment.status = 'PROCESSING';
          break;
        case 'cash':
          stored.payment.method = 'CASH';
          break;
        case 'fingerprint':
          stored.metadata.fingerprint = 'changed';
          break;
        case 'amount':
          stored.total.amount = '999';
          break;
        case 'stale id':
          stored.id = 'other';
          break;
      }
      await expect(resumeCheckout(cart, ready)).rejects.toThrow();
      expect(post).not.toHaveBeenCalled();
    });
    it('defers the receipt GET on an already paid page until verification and pins its order', async () => {
      await linked();
      get.mockResolvedValue(order('PAID'));
      expect(await inspectRecovery(cart, { ...target, paid: true })).toEqual({
        kind: 'verify',
        intent: 'one',
      });
      expect(await verifyPurchase(cart, 'one', undefined, 'different')).toEqual({
        kind: 'unlinked',
      });
      expect(get).not.toHaveBeenCalled();
      expect(cart.getState().totalItems()).toBe(4);
      expect(await verifyPurchase(cart, 'one', undefined, target.id)).toMatchObject({
        kind: 'paid',
      });
      expect(get).toHaveBeenCalledTimes(1);
      expect(cart.getState().totalItems()).toBe(2);
      expect(post).not.toHaveBeenCalled();
    });
    it('offers only verification when payment settled during review', async () => {
      await linked();
      const ready = await review();
      get.mockResolvedValue(order('PAID'));
      expect(await resumeCheckout(cart, ready)).toMatchObject({ kind: 'verify', intent: 'one' });
      expect(cart.getState().totalItems()).toBe(4);
      expect(await verifyPurchase(cart, 'one')).toMatchObject({ kind: 'paid' });
      expect(await inspectRecovery(cart, target)).toEqual({ kind: 'unlinked' });
      expect(cart.getState().totalItems()).toBe(2);
      expect(post).not.toHaveBeenCalled();
    });
    it.each(['provider', 'order', 'intent', 'amount', 'missing secret'])(
      'does not replace a reservation after %s refusal or mismatch',
      async (failure) => {
        await linked();
        const ready = await review();
        if (failure === 'provider') post.mockRejectedValueOnce(new ApiError(409, 'refused'));
        else
          post.mockResolvedValueOnce({
            ...session,
            amount: failure === 'amount' ? '0' : '200',
            currency: 'CAD',
            providerData: failure === 'missing secret' ? {} : session.providerData,
            orderId: failure === 'order' ? 'other' : 'first',
            paymentIntentId: failure === 'intent' ? 'other' : 'one',
          });
        await expect(resumeCheckout(cart, ready)).rejects.toThrow();
        expect(post).toHaveBeenCalledTimes(1);
        expect(localStorage.getItem('ecom.checkout.buyer.a')).toBeTruthy();
        expect(cart.getState().totalItems()).toBe(4);
      }
    );
  });
});
