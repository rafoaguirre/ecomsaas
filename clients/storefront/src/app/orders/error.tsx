'use client';

import Link from 'next/link';
import { ShadcnButton } from '@ecomsaas/ui/shadcn';

export default function OrdersError() {
  return (
    <section className="mx-auto max-w-lg space-y-4 px-4 py-10 text-center">
      <h1 role="alert" className="text-lg font-semibold">
        We couldn’t load your order information.
      </h1>
      <div className="flex flex-wrap items-center justify-center gap-4">
        <ShadcnButton onClick={() => window.location.reload()}>Try again</ShadcnButton>
        <Link href="/orders" className="text-sm font-medium underline">
          My orders
        </Link>
      </div>
    </section>
  );
}
