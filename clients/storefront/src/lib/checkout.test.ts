import { createHash } from 'node:crypto';
import { inspectRecovery, resumeCheckout } from './order-recovery';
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
const second = { ...session, orderId: 'second', paymentIntentId: 'two' };
describe('checkout recovery', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    live = [group('a'), group('b')];
    let tail = Promise.resolve();
    vi.stubGlobal('navigator', {
      locks: {
        request: (_key: string, work: () => Promise<unknown>) => {
          const result = tail.then(work);
          tail = result.then(
            () => {},
            () => {}
          );
          return result;
        },
      },
    });
    post.mockResolvedValue(session);
    get.mockResolvedValue(order());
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
    get.mockResolvedValueOnce(order()).mockRejectedValueOnce(new ApiError(404, 'missing'));
    post.mockResolvedValueOnce(session).mockResolvedValueOnce(second);
    const result = await prepareCheckout(cart, groups, shipping);
    expect(result.sessions[0]?.clientSecret).toBe('example');
    expect(post.mock.calls[2]?.[1]).toEqual(post.mock.calls[0]?.[1]);
    expect(post.mock.calls[3]?.[1]).toEqual(post.mock.calls[1]?.[1]);
    expect(post.mock.calls[0]?.[1].fulfillment.recipientName).toBe('New Recipient');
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
      const address = {
        street: shipping.street,
        city: shipping.city,
        province: shipping.state,
        country: shipping.country,
        postalCode: shipping.postalCode,
      };
      const fulfillment = { type: 'SHIPPING', recipientName: shipping.fullName, address };
      const normalized = { items: original.items, payment: { method: 'STRIPE' }, fulfillment };
      const fingerprint = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
      const stored = {
        ...order(),
        fulfillment,
        metadata: { paymentSetup: 'started', fingerprint },
        total: { amount: '200', currency: 'CAD' },
      };
      get.mockResolvedValue(stored);
      post.mockResolvedValue({ ...session, ...stored.total });
      return { stored, original };
    }
    async function review() {
      const state = await inspectRecovery(cart, target);
      if (state.kind !== 'resume') throw new Error('Missing resume');
      return state;
    }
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
