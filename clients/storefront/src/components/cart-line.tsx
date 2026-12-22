'use client';
import Image from 'next/image';
import Link from 'next/link';
import { useCartStore } from '@/lib/cart-provider';
import type { CartItem } from '@/lib/cart-store';
import { formatPrice } from '@/lib/formatting';
import { catalogImage } from '@/lib/catalog-image';

export function CartLine({ item, onClose }: { item: CartItem; onClose?: () => void }) {
  const updateQuantity = useCartStore((s) => s.updateQuantity);
  const removeItem = useCartStore((s) => s.removeItem);
  const image = catalogImage(item.image);
  return (
    <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-3 [overflow-wrap:anywhere] sm:grid-cols-[auto_minmax(0,1fr)_auto]">
      {/* Thumbnail */}
      <div className="relative flex h-14 w-14 sm:h-20 sm:w-20 shrink-0 items-center justify-center rounded-md border border-border bg-white">
        {image ? (
          <Image
            {...image}
            alt={item.productName}
            fill
            sizes="80px"
            className="rounded-md object-cover"
          />
        ) : (
          <svg
            className="h-8 w-8 text-neutral-300"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={1}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.41a2.25 2.25 0 013.182 0l2.909 2.91m-18 3.75h16.5a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H3.75A1.5 1.5 0 002.25 6v12a1.5 1.5 0 001.5 1.5z"
            />
          </svg>
        )}
      </div>

      {/* Details */}
      <div className="min-w-0">
        <Link
          href={`/stores/${item.storeSlug}/products/${item.productId}`}
          className="font-medium text-foreground hover:text-brand-600 block"
          onClick={onClose}
        >
          {item.productName}
        </Link>
        <span className="text-sm text-muted">{formatPrice(item.price)} each</span>
      </div>

      {/* Quantity + line total */}
      <div className="col-span-full flex flex-wrap items-center justify-between gap-2 sm:col-span-1">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => updateQuantity(item.productId, item.quantity - 1)}
            className="flex h-9 w-9 items-center justify-center rounded border border-border bg-white text-sm text-muted hover:text-foreground"
            aria-label={`Decrease quantity of ${item.productName}`}
          >
            &minus;
          </button>
          <span className="min-w-[2rem] text-center text-sm font-medium">{item.quantity}</span>
          <button
            type="button"
            onClick={() => updateQuantity(item.productId, item.quantity + 1)}
            className="flex h-9 w-9 items-center justify-center rounded border border-border bg-white text-sm text-muted hover:text-foreground"
            aria-label={`Increase quantity of ${item.productName}`}
          >
            +
          </button>
        </div>
        <span className="min-w-[5rem] text-right font-semibold text-foreground">
          {formatPrice({
            amount: String(Number(item.price.amount) * item.quantity),
            currency: item.price.currency,
          })}
        </span>
        <button
          type="button"
          onClick={() => removeItem(item.productId)}
          className="ml-auto py-2 text-sm text-muted hover:text-red-500"
          aria-label={`Remove ${item.productName}${onClose ? ' from cart' : ''}`}
        >
          Remove
        </button>
      </div>
    </div>
  );
}
