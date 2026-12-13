import { cartKey } from './cart-scope';
import { readCart, type CartData } from './cart-store';
import { withCartLock, attemptKey, type CheckoutCart } from './checkout-access';

export const guestKey = cartKey({ kind: 'guest' })!;
export function guestSnapshot() {
  return readCart(guestKey);
}
// Claim the guest snapshot before copying. Matching markers make an interrupted
// move resumable even if the buyer has subsequently emptied the destination.
export async function transferGuest(cart: CheckoutCart, reviewed: CartData) {
  return withCartLock(cart, async ({ user, confirm, check }) => {
    await confirm();
    await cart.persist.rehydrate();
    check();
    const guest = guestSnapshot();
    const { items, receipts } = cart.getState();
    const prefix = 'transfer:' + user + ':';
    const claim = guest.receipts[0];
    if (!guest.items.length || JSON.stringify(guest.items) !== JSON.stringify(reviewed.items))
      throw new Error('Guest items changed. Reload to review them again.');
    if (claim && !claim.startsWith(prefix))
      throw new Error('Finish the interrupted transfer with the original account.');
    const marker = claim ?? prefix + crypto.randomUUID();
    if (!receipts.includes(marker)) {
      if (
        items.length ||
        guest.items.some((i) => localStorage.getItem(attemptKey(user, i.storeId)) !== null)
      )
        throw new Error(
          'Keep these baskets separate. Review your signed-in cart and My Orders first.'
        );
      const original = localStorage.getItem(guestKey);
      if (!original) throw new Error('Reload to review guest items.');
      if (!claim)
        localStorage.setItem(
          guestKey,
          JSON.stringify({ version: 0, state: { items: guest.items, receipts: [marker] } })
        );
      try {
        cart.setState({ items: guest.items, receipts: [...receipts, marker] });
      } catch (error) {
        if (!claim) localStorage.setItem(guestKey, original);
        throw error;
      }
    }
    check();
    const same = guestSnapshot();
    if (same.receipts[0] !== marker || JSON.stringify(same.items) !== JSON.stringify(guest.items))
      throw new Error('Cart changed. Check your basket before continuing.');
    localStorage.removeItem(guestKey);
    cart.setState({ receipts: receipts.filter((r) => r !== marker) });
  });
}
