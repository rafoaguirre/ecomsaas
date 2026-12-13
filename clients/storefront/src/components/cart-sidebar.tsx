'use client';

import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { CartLine } from '@/components/cart-line';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ShadcnButton, ShadcnSeparator } from '@ecomsaas/ui/shadcn';
import { useCartStore } from '@/lib/cart-provider';
import { formatPrice } from '@/lib/formatting';

interface CartSidebarProps {
  open: boolean;
  onClose: () => void;
}

export function CartSidebar({ open, onClose }: CartSidebarProps) {
  const items = useCartStore((s) => s.items);
  const groupedByStore = useCartStore((s) => s.groupedByStore);
  const clearCart = useCartStore((s) => s.clearCart);
  const subtotalsByCurrency = useCartStore((s) => s.subtotalsByCurrency);
  const panelRef = useRef<HTMLDialogElement>(null);
  const router = useRouter();

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel.showModal();
    // The first focusable element is Close. Native modal behavior makes the page inert.
    return () => {
      panel.close();
      document.body.style.overflow = overflow;
    };
  }, [open]);

  if (!open) return null;

  const groups = groupedByStore();
  const count = items.reduce((sum, i) => sum + i.quantity, 0);
  const currencySubtotals = subtotalsByCurrency();

  const modal = (
    <dialog
      ref={panelRef}
      aria-label="Shopping cart"
      onCancel={onClose}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const controls =
          event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, a[href]');
        const first = controls[0],
          last = controls[controls.length - 1];
        if (event.target === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 m-auto w-[calc(100%-1rem)] max-w-3xl rounded-xl bg-white p-0 text-foreground shadow-2xl backdrop:bg-black/50"
    >
      <div className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-y-auto">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-border px-3 sm:px-6 py-4">
          <h2 className="font-display text-xl font-bold text-foreground">
            Your Cart ({count} {count === 1 ? 'item' : 'items'})
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-muted hover:bg-neutral-100 hover:text-foreground"
            aria-label="Close cart"
          >
            <svg
              className="h-5 w-5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Body — scrollable */}
        <div className="min-h-28 flex-auto overflow-y-auto overscroll-contain px-3 sm:px-6 py-5">
          {items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <svg
                className="h-20 w-20 text-neutral-200"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={1}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M2.25 3h1.386c.51 0 .955.343 1.087.835l.383 1.437M7.5 14.25a3 3 0 00-3 3h15.75m-12.75-3h11.218c1.121-2.3 2.1-4.684 2.924-7.138a60.114 60.114 0 00-16.536-1.84M7.5 14.25L5.106 5.272M6 20.25a.75.75 0 11-1.5 0 .75.75 0 011.5 0zm12.75 0a.75.75 0 11-1.5 0 .75.75 0 011.5 0z"
                />
              </svg>
              <p className="mt-4 text-lg font-medium text-foreground">Your cart is empty</p>
              <p className="mt-1 text-sm text-muted">
                Browse stores and add products to get started.
              </p>
              <ShadcnButton variant="primary" className="mt-6" onClick={onClose}>
                Continue Shopping
              </ShadcnButton>
            </div>
          ) : (
            <div className="space-y-6">
              {groups.map((group) => (
                <div key={group.storeId}>
                  {/* Store header */}
                  <div className="mb-3 flex items-center gap-2">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-brand-100 text-sm font-bold text-brand-600">
                      {group.storeName.charAt(0).toUpperCase()}
                    </div>
                    <Link
                      href={`/stores/${group.storeSlug}`}
                      style={{ overflowWrap: 'anywhere' }}
                      className="font-semibold text-foreground hover:text-brand-600"
                      onClick={onClose}
                    >
                      {group.storeName}
                    </Link>
                  </div>

                  {/* Items */}
                  <div className="space-y-3">
                    {group.items.map((item) => (
                      <div
                        className="rounded-lg border border-border bg-neutral-50/50 p-3"
                        key={item.productId}
                      >
                        <CartLine item={item} onClose={onClose} />
                      </div>
                    ))}
                  </div>

                  <ShadcnSeparator className="mt-4" />
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer — always visible */}
        {items.length > 0 && (
          <div className="shrink-0 rounded-b-xl border-t border-border bg-neutral-50 px-3 sm:px-6 py-4">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-sm text-muted">Subtotal</span>
                <p className="mt-0.5 text-xs text-muted">
                  Taxes and delivery calculated at checkout.
                </p>
              </div>
              <div className="text-right">
                {currencySubtotals.map((s) => (
                  <span key={s.currency} className="block text-xl font-bold text-foreground">
                    {formatPrice(s)}
                  </span>
                ))}
              </div>
            </div>
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
              <button
                type="button"
                onClick={clearCart}
                className="text-sm text-muted hover:text-red-500"
              >
                Clear cart
              </button>
              <ShadcnButton
                variant="primary"
                className="sm:flex-1"
                size="lg"
                onClick={() => {
                  onClose();
                  router.push('/checkout');
                }}
              >
                Proceed to Checkout
              </ShadcnButton>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );

  return createPortal(modal, document.body);
}
