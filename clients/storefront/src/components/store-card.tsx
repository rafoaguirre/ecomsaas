import Image from 'next/image';
import Link from 'next/link';
import type { StoreListItem } from '@/lib/api';
import { STORE_TYPE_LABELS } from '@/lib/constants';
import { catalogImage } from '@ecomsaas/api-client';

export function StoreCard({ store }: { store: StoreListItem }) {
  const cover = catalogImage(store.coverImage);
  return (
    <Link
      href={`/stores/${store.slug}`}
      className="group block overflow-hidden rounded-2xl border border-border bg-white shadow-sm transition-shadow hover:shadow-md"
    >
      <div className="relative flex aspect-[9/5] items-center justify-center bg-gradient-to-br from-slate-100 to-stone-200">
        {cover ? (
          <Image
            {...cover}
            fill
            alt=""
            sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 400px"
            className="object-cover"
          />
        ) : (
          <span aria-hidden="true" className="font-serif text-6xl text-slate-600">
            {store.name.charAt(0).toUpperCase()}
          </span>
        )}
      </div>
      <div className="p-5">
        <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#366259]">
          {STORE_TYPE_LABELS[store.storeType] ?? store.storeType}
        </p>
        <div className="mt-1 flex items-center justify-between gap-2">
          <h2 className="font-display text-xl font-bold tracking-tight text-foreground group-hover:text-brand-600">
            {store.name}
          </h2>
          <span aria-hidden="true" className="text-xl text-muted">
            ↗
          </span>
        </div>
        {store.description && (
          <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-muted">
            {store.description}
          </p>
        )}
      </div>
    </Link>
  );
}
