import { createStore } from 'zustand/vanilla';
import { cartKey, type CartScope } from './cart-scope';
import { persist } from 'zustand/middleware';

// ── Types ───────────────────────────────────────────────────────

export interface CartItem {
  productId: string;
  /** A removed product added again is a new line, even with the same quantity. */
  lineId?: string;
  productName: string;
  productSlug: string;
  storeId: string;
  storeName: string;
  storeSlug: string;
  price: { amount: string; currency: string };
  image?: string;
  quantity: number;
}

// An empty cart can be replaced in another tab before this one observes the empty state.
export function sharesCartLine(previous: CartItem[], current: CartItem[]) {
  const ids = new Map(previous.map((item) => [item.productId, item]));
  return current.some((item) => {
    const original = ids.get(item.productId);
    return original?.storeId === item.storeId && original.lineId === item.lineId;
  });
}

export interface StoreGroup {
  storeId: string;
  storeName: string;
  storeSlug: string;
  items: CartItem[];
}

export interface CartData {
  items: CartItem[];
  receipts: string[];
}
export interface CartState extends CartData {
  // Actions
  addItem: (item: Omit<CartItem, 'quantity'>, quantity?: number) => boolean;
  removeItem: (productId: string) => void;
  updateQuantity: (productId: string, quantity: number) => void;
  clearStore: (storeId: string) => void;
  clearCart: () => void;

  // Computed helpers
  totalItems: () => number;
  totalPrice: () => number;
  groupedByStore: () => StoreGroup[];
  subtotalsByCurrency: () => { amount: string; currency: string }[];
  getItemQuantity: (productId: string) => number;
}

// ── Store ───────────────────────────────────────────────────────

export class CartStorageError extends Error {
  constructor() {
    super(
      'Cart storage is unavailable. Enable site data and reload. Check My Orders before paying again.'
    );
  }
}
function validItem(item: CartItem) {
  return (
    item &&
    [
      item.productId,
      item.storeId,
      item.productName,
      item.storeName,
      item.storeSlug,
      item.productSlug,
      item.price?.amount,
      item.price?.currency,
    ].every((v) => typeof v === 'string' && v.length > 0) &&
    (item.lineId === undefined || typeof item.lineId === 'string') &&
    Number.isSafeInteger(item.quantity) &&
    item.quantity > 0 &&
    Number.isFinite(Number(item.price.amount)) &&
    (item.image === undefined || typeof item.image === 'string')
  );
}
export function readCart(key: string): CartData {
  const raw = localStorage.getItem(key);
  if (raw === null) return { items: [], receipts: [] };
  const { state, version } = JSON.parse(raw);
  if (
    version !== 0 ||
    !Array.isArray(state?.items) ||
    !state.items.every(validItem) ||
    new Set(state.items.map((i: CartItem) => i.productId)).size !== state.items.length ||
    (state.receipts !== undefined &&
      (!Array.isArray(state.receipts) ||
        !state.receipts.every((r: unknown) => typeof r === 'string')))
  )
    throw new CartStorageError();
  return { items: state.items, receipts: state.receipts ?? [] };
}

export function createCartStore(scope: CartScope, generation = 0, onError: () => void = () => {}) {
  const key = cartKey(scope);
  let active = !!key;
  let ready = false;
  const fail = () => {
    ready = false;
    onError();
  };
  const store = createStore<CartState>()(
    persist<CartState, [], [], CartData>(
      (write, get) => {
        // Do not let stale controls replace a newer snapshot from another tab.
        function set(change: Partial<CartData> | ((state: CartState) => Partial<CartData>)) {
          if (!active || !ready || !key) return false;
          try {
            const latest = readCart(key);
            if (latest.receipts.some((r) => r.startsWith('transfer:')) && scope.kind === 'guest')
              throw new CartStorageError();
            write({
              ...latest,
              ...(typeof change === 'function' ? change({ ...get(), ...latest }) : change),
            });
            return true;
          } catch {
            fail();
            return false;
          }
        }
        return {
          items: [],
          receipts: [],

          addItem: (item, quantity = 1) => {
            return set((state) => {
              const existing = state.items.find((i) => i.productId === item.productId);
              if (existing) {
                return {
                  items: state.items.map((i) =>
                    i.productId === item.productId
                      ? { ...i, ...item, lineId: i.lineId, quantity: i.quantity + quantity }
                      : i
                  ),
                };
              }
              return {
                items: [...state.items, { ...item, lineId: crypto.randomUUID(), quantity }],
              };
            });
          },

          removeItem: (productId) => {
            set((state) => ({
              items: state.items.filter((i) => i.productId !== productId),
            }));
          },

          updateQuantity: (productId, quantity) => {
            if (quantity <= 0) {
              get().removeItem(productId);
              return;
            }
            set((state) => ({
              items: state.items.map((i) => (i.productId === productId ? { ...i, quantity } : i)),
            }));
          },

          clearStore: (storeId) => {
            set((state) => ({
              items: state.items.filter((i) => i.storeId !== storeId),
            }));
          },

          clearCart: () => set({ items: [] }),

          totalItems: () => get().items.reduce((sum, i) => sum + i.quantity, 0),

          totalPrice: () =>
            get().items.reduce((sum, i) => sum + Number(i.price.amount) * i.quantity, 0),

          groupedByStore: () => {
            const groups = new Map<string, StoreGroup>();
            for (const item of get().items) {
              let group = groups.get(item.storeId);
              if (!group) {
                group = {
                  storeId: item.storeId,
                  storeName: item.storeName,
                  storeSlug: item.storeSlug,
                  items: [],
                };
                groups.set(item.storeId, group);
              }
              group.items.push(item);
            }
            return Array.from(groups.values());
          },

          getItemQuantity: (productId) =>
            get().items.find((i) => i.productId === productId)?.quantity ?? 0,

          subtotalsByCurrency: () => {
            const totals: Record<string, number> = {};
            for (const item of get().items) {
              const c = item.price.currency;
              totals[c] = (totals[c] ?? 0) + Number(item.price.amount) * item.quantity;
            }
            return Object.entries(totals).map(([currency, amount]) => ({
              amount: String(amount),
              currency,
            }));
          },
        };
      },
      {
        name: key ?? '',
        skipHydration: true,
        partialize: ({ items, receipts }) => ({ items, receipts }),
        storage: {
          getItem: (name) => {
            const state = readCart(name);
            if (scope.kind === 'guest' && state.receipts.length) throw new CartStorageError();
            return { state, version: 0 };
          },
          setItem: (name, value) => {
            if (!active || !ready) throw new CartStorageError();
            const raw = JSON.stringify(value);
            localStorage.setItem(name, raw);
            if (localStorage.getItem(name) !== raw) throw new CartStorageError();
          },
          removeItem: (name) => localStorage.removeItem(name),
        },
      }
    )
  );
  return {
    ...store,
    scope,
    generation,
    key,
    isActive: () => active,
    dispose() {
      active = false;
    },
    persist: {
      async rehydrate() {
        if (!active) return;
        await store.persist.rehydrate();
        if (!active) return;
        if (!store.persist.hasHydrated()) {
          fail();
          throw new CartStorageError();
        }
        ready = true;
      },
    },
    setState(change: Partial<CartData>) {
      if (!active || !ready) throw new CartStorageError();
      try {
        store.setState(change);
      } catch {
        // Zustand publishes before writing. Restore the durable snapshot on failure.
        void store.persist.rehydrate();
        throw new CartStorageError();
      }
    },
  };
}
export type CartApi = ReturnType<typeof createCartStore>;
