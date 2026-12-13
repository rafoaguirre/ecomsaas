import { canCheckout } from '@ecomsaas/domain';
import { createClient } from './supabase/client';
import type { CartApi } from './cart-store';
export type CheckoutCart = Pick<
  CartApi,
  'scope' | 'generation' | 'isActive' | 'getState' | 'setState' | 'persist'
>;
export class SignInRequired extends Error {
  constructor() {
    super('Sign in to resume checkout.');
  }
}
export class Superseded extends Error {
  constructor() {
    super('Your account changed. Reopen checkout.');
  }
}
export class Unlinked extends Error {
  constructor() {
    super('Check My Orders before paying again. This browser cannot link the earlier checkout.');
  }
}
export class PaymentOutcomeError extends Error {}
export function attemptKey(userId: string, storeId: string) {
  return 'ecom.checkout.' + userId + '.' + storeId;
}
export function pendingKey(userId: string, intent: string) {
  return 'ecom.pending.' + userId + '.' + intent;
}
export async function withCartLock<T>(
  cart: CheckoutCart,
  work: (access: CheckoutAccess) => Promise<T>,
  signal?: AbortSignal,
  mode: 'wait' | 'immediate' = 'wait'
): Promise<T> {
  if (cart.scope.kind !== 'buyer') throw new SignInRequired();
  if (!navigator.locks)
    throw new Error(
      'Use a browser with Web Locks over HTTPS. Check My Orders before paying again.'
    );
  const user = cart.scope.id;
  const generation = cart.generation;
  function check() {
    if (signal?.aborted || !cart.isActive() || cart.generation !== generation)
      throw new Superseded();
  }
  async function confirm() {
    check();
    const { data, error } = await createClient().auth.getUser();
    check();
    if (error && error.name !== 'AuthSessionMissingError' && error.status !== 401) throw error;
    if (!data.user || error || data.user.id !== user) throw new SignInRequired();
    if (!canCheckout(data.user.app_metadata?.role))
      throw new PaymentOutcomeError('Sign in with a customer account to check out.');
  }
  async function run() {
    await confirm();
    return work({ user, cart, confirm, check });
  }
  if (mode === 'immediate') {
    // Never queue a Pay click behind a confirmation or an unresolved receipt in another tab.
    return navigator.locks.request('ecomsaas.checkout', { ifAvailable: true }, (lock) => {
      if (!lock) throw new PaymentOutcomeError('Another checkout is active.');
      return run();
    });
  }
  return navigator.locks.request('ecomsaas.checkout', run);
}
export interface CheckoutAccess {
  user: string;
  cart: CheckoutCart;
  confirm: () => Promise<void>;
  check: () => void;
}
