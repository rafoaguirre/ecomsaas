'use client';
import { useEffect, useState } from 'react';
import { useCartApi, useCartStore } from '@/lib/cart-provider';
import { guestKey, guestSnapshot, transferGuest } from '@/lib/guest-transfer';
import { formatPrice } from '@/lib/formatting';
import type { CartData } from '@/lib/cart-store';

export function GuestItems() {
  const cart = useCartApi();
  const occupied = useCartStore((s) => !!s.items.length);
  const [snapshot, setSnapshot] = useState<CartData>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    function load() {
      setOpen(false);
      try {
        const next = guestSnapshot();
        const claim = next.receipts[0];
        setSnapshot(
          !claim ||
            (cart.scope.kind === 'buyer' && claim.startsWith('transfer:' + cart.scope.id + ':'))
            ? next
            : undefined
        );
        setError('');
      } catch {
        setError('Guest items could not be read. Check site storage and reload.');
      }
    }
    function changed(e: StorageEvent) {
      if (e.key === guestKey) load();
    }
    load();
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [cart]);
  if (!snapshot?.items.length) return error ? <p role="alert">{error}</p> : null;
  const claimed = !!snapshot.receipts.length;
  async function move() {
    if (!snapshot || busy) return;
    setBusy(true);
    try {
      await transferGuest(cart, snapshot);
      setSnapshot(undefined);
      setError('');
    } catch (e) {
      setError(
        e instanceof Error && !(e instanceof DOMException)
          ? e.message
          : 'Transfer interrupted. Enable site storage and reload with the same account to finish.'
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <aside className="mx-auto my-5 w-full max-w-3xl space-y-3 rounded-lg border border-border bg-white p-5">
      <p>This browser has {snapshot.items.reduce((n, i) => n + i.quantity, 0)} guest items.</p>
      {occupied && !claimed ? (
        <p>Your baskets are separate. Continue with your signed-in cart below.</p>
      ) : open ? (
        <>
          <ul>
            {snapshot.items.map((i) => (
              <li key={i.productId}>
                {i.quantity} × {i.productName} · {i.storeName} · {formatPrice(i.price)} each
              </li>
            ))}
          </ul>
          <button className="mr-4 font-semibold text-brand-600" disabled={busy} onClick={move}>
            {claimed ? 'Finish transfer' : 'Move to my cart'}
          </button>
        </>
      ) : (
        <button className="mr-4 font-semibold text-brand-600" onClick={() => setOpen(true)}>
          Review guest items
        </button>
      )}
      <button
        disabled={busy}
        className="underline"
        onClick={() => {
          setSnapshot(undefined);
          setError('');
        }}
      >
        Keep separate
      </button>
      {error && <p role="alert">{error}</p>}
    </aside>
  );
}
