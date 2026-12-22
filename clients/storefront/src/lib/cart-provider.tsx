'use client';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import { useStore } from 'zustand';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createCartStore, type CartApi, type CartState } from './cart-store';
import { cartKey, legacyCartKey, shopper, type CartScope } from './cart-scope';
import { createClient } from './supabase/client';

type View = {
  demoSiteKey?: string;
  cart: CartApi;
  status: 'loading' | 'ready' | 'storage' | 'auth';
};
const Context = createContext<View | null>(null);
const identityKey = 'ecomsaas-cart:v2:identity';
function useCart() {
  const view = useContext(Context);
  if (!view) throw new Error('CartProvider is missing');
  return view;
}
export function useDemoSiteKey() {
  return useCart().demoSiteKey;
}
export function useCartApi() {
  return useCart().cart;
}
export function useCartReady() {
  return useCart().status === 'ready';
}
export function useCartStore<T>(selector: (state: CartState) => T) {
  return useStore(useCartApi(), selector);
}

// Only owner-sensitive UI remounts. Public pages still render on the server.
export function CartBoundary({ children }: { children: ReactNode }) {
  const { cart, status } = useCart();
  if (status !== 'ready')
    return status === 'loading' ? (
      <p role="status" className="p-8 text-center">
        Loading your cart…
      </p>
    ) : null;
  return <div key={cart.generation}>{children}</div>;
}
export function CartProvider({
  initial,
  children,
  demoSiteKey,
}: {
  initial: CartScope;
  demoSiteKey?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const [neutral] = useState(() => createCartStore({ kind: 'unknown' }));
  const [view, setView] = useState<View>({ cart: neutral, status: 'loading' });
  const [legacy, setLegacy] = useState(false);
  const generation = useRef(0);
  const serverKey = cartKey(initial);
  useEffect(() => {
    const auth = demoSiteKey ? null : createClient().auth;
    let current = neutral;
    let disposed = false;
    let request = 0;
    function hide(status: View['status']) {
      current.dispose();
      current = neutral;
      setView({ cart: neutral, status });
    }
    function matches(scope: CartScope) {
      return (
        cartKey(scope) === current.key &&
        (scope.kind !== 'buyer' ||
          current.scope.kind !== 'buyer' ||
          scope.restricted === current.scope.restricted)
      );
    }
    function storageError() {
      hide('storage');
    }
    async function resolve(invalidate = false, notify = true) {
      const seq = ++request;
      if (invalidate) hide('loading');
      let scope: CartScope;
      try {
        const { data, error } = auth ? await auth.getUser() : { data: { user: null }, error: null };
        scope = shopper(data.user, error);
      } catch {
        scope = { kind: 'unknown' };
      }
      if (disposed || seq !== request) return;
      const key = cartKey(scope);
      if (!key) {
        hide('auth');
        return;
      }
      if (matches(scope) && current.isActive()) return;
      hide('loading');
      // Do not expose interactive checkout until the server layout agrees.
      // Otherwise its subsequent refresh can discard a newly started draft.
      if (serverKey !== key && serverKey) {
        router.refresh();
        return;
      }
      const next = createCartStore(scope, ++generation.current, () => {
        if (current === next) storageError();
      });
      try {
        // A change event is a hint to fetch the session. Never trust a stored ID.
        if (notify && localStorage.getItem(identityKey) !== key)
          localStorage.setItem(identityKey, key);
        setLegacy(!!auth && localStorage.getItem(legacyCartKey) !== null);
        await next.persist.rehydrate();
        if (disposed || seq !== request) {
          next.dispose();
          return;
        }
        current = next;
        setView({ cart: next, status: 'ready' });
      } catch {
        next.dispose();
        if (!disposed && seq === request) storageError();
      }
    }
    function storage(event: StorageEvent) {
      if (event.key === identityKey || event.key === null) {
        void resolve(true, false);
        return;
      }
      if (auth && event.key === legacyCartKey) setLegacy(event.newValue !== null);
      if (event.key === current.key)
        void current.persist.rehydrate().catch(() => {
          /* store reports the failure */
        });
    }
    function focus() {
      void resolve();
    }
    function restored(event: PageTransitionEvent) {
      if (event.persisted) void resolve(true);
    }
    function suspend(event: PageTransitionEvent) {
      if (event.persisted) {
        request++;
        hide('loading');
      }
    }
    const subscription = auth?.onAuthStateChange(
      (event: AuthChangeEvent, session: Session | null) => {
        if (event === 'INITIAL_SESSION') return;
        const next = shopper(session?.user ?? null, null);
        if (!matches(next)) {
          request++;
          hide('loading');
          // Supabase may still hold the auth lock during its callback.
          setTimeout(() => {
            if (!disposed) void resolve();
          }, 0);
        }
      }
    ).data.subscription;
    window.addEventListener('storage', storage);
    window.addEventListener('focus', focus);
    window.addEventListener('pageshow', restored);
    window.addEventListener('pagehide', suspend);
    void resolve();
    return () => {
      disposed = true;
      current.dispose();
      subscription?.unsubscribe();
      window.removeEventListener('storage', storage);
      window.removeEventListener('focus', focus);
      window.removeEventListener('pageshow', restored);
      window.removeEventListener('pagehide', suspend);
    };
  }, [serverKey, router, neutral, demoSiteKey]);
  function acknowledge() {
    try {
      localStorage.removeItem(legacyCartKey);
      setLegacy(false);
    } catch {
      view.cart.dispose();
      setView({ cart: neutral, status: 'storage' });
    }
  }
  return (
    <Context.Provider value={{ ...view, demoSiteKey }}>
      {legacy && (
        <aside className="bg-amber-50 p-3 text-center text-sm">
          Older carts need rebuilding on this device. Check{' '}
          <Link className="underline" href="/orders">
            My Orders
          </Link>{' '}
          before buying again.{' '}
          <button className="underline" onClick={acknowledge}>
            Dismiss and discard old cart
          </button>
        </aside>
      )}
      {(view.status === 'storage' || view.status === 'auth') && (
        <div role="alert" className="bg-amber-50 p-4 text-center">
          {view.status === 'auth'
            ? 'We couldn’t confirm your account.'
            : 'We couldn’t load or save your cart. Enable site storage.'}{' '}
          <button className="underline" onClick={() => window.location.reload()}>
            Reload
          </button>
          {!demoSiteKey && (
            <>
              {' '}
              or check{' '}
              <Link className="underline" href="/orders">
                My Orders
              </Link>{' '}
              before paying again.
            </>
          )}
        </div>
      )}
      {children}
    </Context.Provider>
  );
}
