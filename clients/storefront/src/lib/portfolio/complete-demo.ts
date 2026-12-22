import type { CartApi } from '@/lib/cart-store';

export async function completeDemo(cart: CartApi, token: string) {
  if (cart.scope.kind !== 'guest' || !token || !cart.isActive() || !cart.getState().items.length)
    throw new Error('Expected a guest cart');
  const previous = JSON.stringify(cart.getState().items);
  const response = await fetch('/demo/complete', {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { 'Content-Type': 'text/plain' },
    body: token,
    signal: AbortSignal.timeout(10000),
  });
  if (response.status !== 204) throw new Error('Verification failed');
  await cart.persist.rehydrate();
  if (!cart.isActive() || JSON.stringify(cart.getState().items) !== previous)
    throw new Error('Cart changed');
  cart.setState({ items: [] });
}
