import { beforeEach, describe, it, expect, vi } from 'vitest';
import { prepareCheckout, verifyPurchase } from './checkout';
import { ApiError } from '@ecomsaas/api-client';
import type { StoreGroup } from './cart-store';
const { post, get, update } = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), update: vi.fn() }));
vi.mock('./api-client', async () => ({
  api: { post, get },
  ApiError: (await import('@ecomsaas/api-client')).ApiError,
}));
vi.mock('./supabase/client', () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'buyer' } } }) } }),
}));
let live: StoreGroup[];
vi.mock('./cart-store', () => ({
  useCartStore: {
    setState: update,
    persist: { rehydrate: vi.fn() },
    getState: () => ({ groupedByStore: () => live }),
  },
}));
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
  status: state,
  payment: { method: 'STRIPE', provider: 'stripe', providerPaymentId: 'one', status },
  items: [{ productId: 'a', quantity: 2 }],
});
const second = { ...session, orderId: 'second', paymentIntentId: 'two' };
describe('checkout recovery', () => {
  beforeEach(() => {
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
  });
  it('validates every store before making a payment request', async () => {
    const mixed = group('b');
    mixed.items.push(...group('b', 'USD').items);
    await expect(prepareCheckout([group('a'), mixed], shipping)).rejects.toThrow('currency');
    expect(post).not.toHaveBeenCalled();
  });
  it('retains both keys when the second store fails and reads the shared provider data', async () => {
    post
      .mockResolvedValueOnce(session)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(session);
    const groups = [group('a'), group('b')];
    await expect(prepareCheckout(groups, shipping)).rejects.toThrow('offline');
    get.mockResolvedValueOnce(order()).mockRejectedValueOnce(new ApiError(404, 'missing'));
    post.mockResolvedValueOnce(session).mockResolvedValueOnce(second);
    const result = await prepareCheckout(groups, shipping);
    expect(result.sessions[0]?.clientSecret).toBe('example');
    expect(post.mock.calls[2]?.[1]).toEqual(post.mock.calls[0]?.[1]);
    expect(post.mock.calls[3]?.[1]).toEqual(post.mock.calls[1]?.[1]);
    expect(post.mock.calls[0]?.[1].fulfillment.recipientName).toBe('New Recipient');
  });
  it('keeps ready sessions payable if a later store is throttled', async () => {
    post.mockResolvedValueOnce(session).mockRejectedValueOnce(new ApiError(429, 'Wait'));
    const ready = await prepareCheckout(live, shipping);
    expect(ready.deferred).toBe(true);
    expect(ready.sessions.map((s) => s.orderId)).toEqual(['first']);
    get.mockResolvedValue(order('PAID'));
    expect(await verifyPurchase('one')).toBe(true);
    live = [group('b')];
    post.mockResolvedValueOnce(second);
    const remaining = await prepareCheckout(live, shipping);
    expect(remaining.deferred).toBe(false);
    expect(remaining.sessions.map((s) => s.orderId)).toEqual(['second']);
    expect(post).toHaveBeenCalledTimes(3);
  });
  it('checks identity and payment and consumes only confirmed quantities once', async () => {
    expect(await verifyPurchase('unrelated')).toBe(false);
    post.mockResolvedValue(session);
    await prepareCheckout([group('a')], shipping);
    get
      .mockResolvedValueOnce({ ...order('PAID'), userId: 'other' })
      .mockResolvedValue(order('PAID'));
    await expect(verifyPurchase('one')).rejects.toThrow('do not match');
    expect(update).not.toHaveBeenCalled();
    expect(await verifyPurchase('one')).toBe(true);
    expect(
      update.mock.calls[0]
        ?.[0]({
          items: [
            { productId: 'a', storeId: 'a', quantity: 3 },
            { productId: 'b', storeId: 'b', quantity: 2 },
          ],
        })
        .items.map((i: { quantity: number }) => i.quantity)
    ).toEqual([1, 2]);
    expect(await verifyPurchase('one')).toBe(false);
    expect(update).toHaveBeenCalledTimes(1);
  });
  it.each(['REVIEW_REQUIRED', 'CANCELLED', 'FAILED'])(
    'keeps the basket when payment is %s',
    async (status) => {
      post.mockResolvedValue(session);
      await prepareCheckout([group('a')], shipping);
      get.mockResolvedValue(order(status));
      await expect(verifyPurchase('one')).rejects.toThrow(/Payment (needs review|failed)/);
      expect(update).not.toHaveBeenCalled();
    }
  );
  it('allows a fresh attempt only after a verified terminal cancellation', async () => {
    await prepareCheckout([group('a')], shipping);
    get.mockResolvedValueOnce(order('CANCELLED'));
    await expect(prepareCheckout([group('a')], shipping)).rejects.toThrow('cancelled');
    expect(post).toHaveBeenCalledTimes(1);
    get.mockResolvedValueOnce(order('CANCELLED', 'CANCELLED'));
    post.mockResolvedValueOnce(second);
    await prepareCheckout([group('a')], shipping);
    expect(post.mock.calls[0]?.[1].attemptId).not.toEqual(post.mock.calls[1]?.[1].attemptId);
    expect(await verifyPurchase('one')).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });
  it.each([400, 404, 409])(
    'allows an edit after a first request rejected before placement (%s)',
    async (status) => {
      post.mockRejectedValueOnce(new ApiError(status, 'Invalid product'));
      const basket = group('a');
      live = [basket];
      await expect(prepareCheckout(live, shipping)).rejects.toThrow('Invalid product');
      basket.items[0]!.quantity++;
      await prepareCheckout(live, shipping);
      expect(get).not.toHaveBeenCalled();
      expect(post.mock.calls[0]?.[1].attemptId).not.toEqual(post.mock.calls[1]?.[1].attemptId);
    }
  );
  it('holds a changed cart during an uncertain setup, then consumes a delayed payment without placing more items', async () => {
    const basket = group('a');
    live = [basket];
    post.mockRejectedValueOnce(new Error('timeout'));
    await expect(prepareCheckout(live, shipping)).rejects.toThrow('timeout');
    basket.items[0]!.quantity++;
    get.mockRejectedValueOnce(new ApiError(404, 'not yet visible'));
    await expect(prepareCheckout(live, shipping)).rejects.toThrow('earlier checkout');
    expect(get).toHaveBeenCalledWith(
      '/api/v1/stores/a/checkout/' + post.mock.calls[0]?.[1].attemptId,
      { cache: 'no-store' }
    );
    get.mockResolvedValueOnce({ orderId: 'first' }).mockResolvedValueOnce(order('PAID'));
    await expect(prepareCheckout(live, shipping)).rejects.toThrow('remaining items');
    expect(post).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]?.[0]({ items: basket.items }).items[0].quantity).toBe(1);
  });
  it('blocks replacing an existing intent for an edited basket and verifies the old receipt', async () => {
    const basket = group('a');
    live = [basket];
    await prepareCheckout(live, shipping);
    basket.items[0]!.quantity++;
    await expect(prepareCheckout(live, shipping)).rejects.toThrow('earlier checkout');
    get.mockResolvedValueOnce(order('PAID'));
    expect(await verifyPurchase('one')).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
  });
  it('serializes tabs and prevents stale cart resubmission after another tab paid', async () => {
    const groups = [group('a')];
    await Promise.all([prepareCheckout(groups, shipping), prepareCheckout(groups, shipping)]);
    expect(post.mock.calls[0]?.[1].attemptId).toEqual(post.mock.calls[1]?.[1].attemptId);
    get.mockResolvedValue(order('PAID'));
    expect(await Promise.all([verifyPurchase('one'), verifyPurchase('one')])).toEqual([
      true,
      false,
    ]);
    expect(update).toHaveBeenCalledTimes(1);
    live = [];
    await expect(prepareCheckout(groups, shipping)).rejects.toThrow('another tab');
    expect(post).toHaveBeenCalledTimes(2);
  });
  it('reconciles an earlier paid store before submitting the remaining store', async () => {
    await prepareCheckout([group('a')], shipping);
    get.mockResolvedValueOnce(order('PAID'));
    post.mockResolvedValueOnce(second);
    const result = await prepareCheckout(live, shipping);
    expect(result.paid).toEqual(['first']);
    expect(result.sessions.map((s) => s.orderId)).toEqual(['second']);
    expect(post).toHaveBeenCalledTimes(2);
  });
});
