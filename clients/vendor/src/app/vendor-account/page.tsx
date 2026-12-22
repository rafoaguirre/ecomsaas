import { runtimeValue } from '@ecomsaas/api-client';
import Link from 'next/link';
import { buttonVariants } from '@ecomsaas/ui/shadcn';

export default function VendorAccountPage() {
  const shop =
    runtimeValue('STOREFRONT_URL') ??
    (runtimeValue('SITE_URL')?.startsWith('http://localhost:')
      ? 'http://localhost:3001'
      : undefined);
  return (
    <main className="mx-auto max-w-lg space-y-5 px-5 py-16">
      <h1 className="font-display text-2xl font-bold">A vendor account is required</h1>
      <p>
        This account can’t set up or manage a store. Sign in with a vendor account or return to the
        marketplace to shop.
      </p>
      <div className="flex flex-wrap items-center gap-5">
        <Link className={buttonVariants({ variant: 'primary' })} href="/login">
          Switch account
        </Link>
        {shop && (
          <a href={shop} className="underline">
            Go to the marketplace
          </a>
        )}
      </div>
    </main>
  );
}
