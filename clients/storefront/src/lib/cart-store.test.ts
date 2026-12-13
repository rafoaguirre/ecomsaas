import { beforeEach, it, expect, vi } from 'vitest';
import { createCartStore, sharesCartLine } from './cart-store';
import { cartKey, shopper } from './cart-scope';

const buyer = { kind: 'buyer', id: 'a' } as const;
const guest = { kind: 'guest' } as const;
const item = {
  productId: 'tea',
  productName: 'Tea',
  productSlug: 'tea',
  storeId: 'a',
  storeName: 'Shop',
  storeSlug: 'shop',
  price: { amount: '1', currency: 'CAD' },
};
const data = new Map<string, string>();
beforeEach(() => {
  data.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  });
});
async function open(scope: Parameters<typeof createCartStore>[0]) {
  const cart = createCartStore(scope);
  await cart.persist.rehydrate();
  return cart;
}
it.each([0, 1])('separates guest (%i), buyer A and buyer B across logins', async (n) => {
  if (n) (await open(guest)).getState().addItem(item);
  const first = await open(buyer);
  expect(first.getState().totalItems()).toBe(0);
  first.getState().addItem(item, 2);
  first.dispose();
  first.getState().clearCart();
  expect((await open(guest)).getState().totalItems()).toBe(n);
  expect((await open({ ...buyer, id: 'b' })).getState().totalItems()).toBe(0);
  expect((await open(buyer)).getState().totalItems()).toBe(2);
});
it('keeps draft scope on a quantity edit but discards it after the last line goes away', async () => {
  const first = await open(buyer);
  first.getState().addItem(item);
  const draft = first.getState().items;
  const other = await open(buyer);
  other.getState().updateQuantity('tea', 2);
  expect(sharesCartLine(draft, other.getState().items)).toBe(true);
  other.getState().clearCart();
  expect(sharesCartLine(draft, other.getState().items)).toBe(false);
  other.getState().addItem(item);
  await first.persist.rehydrate();
  expect(sharesCartLine(draft, first.getState().items)).toBe(false);
});
it('never reads the legacy basket or persists unknown ownership', async () => {
  data.set('ecomsaas-cart', JSON.stringify({ state: { items: [{ ...item, quantity: 2 }] } }));
  const cart = await open({ kind: 'unknown' });
  cart.getState().addItem(item);
  expect(cart.getState().items).toEqual([]);
  expect((await open(buyer)).getState().items).toEqual([]);
  expect([...data.keys()]).toEqual(['ecomsaas-cart']);
});
it.each(['{', '{}', '{"state":{"items":[{}]}}'])(
  'rejects malformed cart data without overwriting it',
  async (raw) => {
    data.set(cartKey(buyer)!, raw);
    const cart = createCartStore(buyer);
    await expect(cart.persist.rehydrate()).rejects.toThrow();
    cart.getState().clearCart();
    expect(data.get(cartKey(buyer)!)).toBe(raw);
  }
);
it('refreshes another tab without writing back and resets when storage is cleared', async () => {
  const a = await open(buyer),
    b = await open(buyer);
  a.getState().addItem(item);
  const writes = vi.spyOn(localStorage, 'setItem');
  await b.persist.rehydrate();
  expect(b.getState().totalItems()).toBe(1);
  data.clear();
  await b.persist.rehydrate();
  expect(b.getState().totalItems()).toBe(0);
  expect(writes).not.toHaveBeenCalled();
});

it('treats a transient auth error as unknown and a missing session as guest', () => {
  expect(shopper(null, { name: 'AuthRetryableFetchError' })).toEqual({ kind: 'unknown' });
  expect(shopper(null, { name: 'AuthSessionMissingError' })).toEqual({ kind: 'guest' });
  expect(cartKey({ kind: 'buyer', id: ' ' })).toBeNull();
});
it.each([
  ['Vendor', true],
  ['Customer', false],
  ['Buyer', false],
  ['Admin', false],
  [undefined, false],
  ['unknown', false],
  ['Supplier', true],
] as const)('maps signed role %s to the checkout restriction', (role, restricted) => {
  expect(shopper({ id: 'a', app_metadata: { role } }, null)).toEqual({ ...buyer, restricted });
});
it('does not expose a cart when storage is disabled', async () => {
  vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
    throw Error('blocked');
  });
  const fail = vi.fn();
  const cart = createCartStore(buyer, 1, fail);
  await expect(cart.persist.rehydrate()).rejects.toThrow();
  expect(fail).toHaveBeenCalledTimes(1);
  expect(cart.getState().addItem(item)).toBe(false);
  expect(data.size).toBe(0);
});
