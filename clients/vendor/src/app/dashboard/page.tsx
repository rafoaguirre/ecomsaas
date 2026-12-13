import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { requireVendorContext } from '@/lib/auth';
import {
  ShadcnBadge,
  ShadcnCard,
  ShadcnCardContent,
  ShadcnCardDescription,
  ShadcnCardHeader,
  ShadcnCardTitle,
} from '@ecomsaas/ui/shadcn';

export default async function DashboardPage() {
  const { vendorProfile, store } = await requireVendorContext();
  const supabase = await createClient();

  // Count products
  const { count: productCount, error: productError } = await supabase
    .from('products')
    .select('id', { count: 'exact', head: true })
    .eq('store_id', store.id)
    .eq('is_active', true);

  // Count orders
  const { count: orderCount, error: orderError } = await supabase
    .from('orders')
    .select('id', { count: 'exact', head: true })
    .eq('store_id', store.id);

  if (productError || orderError) throw new Error('Dashboard counts unavailable');
  const { data: totals, error } = await supabase.rpc('vendor_paid_totals', {
    p_store_id: store.id,
  });
  if (error) throw new Error('Revenue totals unavailable');
  const formattedRevenue =
    (totals as { currency: string; amount: string }[])
      .map(({ currency, amount }) => {
        const units = BigInt(amount);
        return (
          currency +
          ' ' +
          (units / BigInt(100)).toLocaleString('en-US') +
          '.' +
          String(units % BigInt(100)).padStart(2, '0')
        );
      })
      .join(' · ') || '—';

  const stats = [
    {
      label: 'Products',
      value: productCount ?? 0,
      description: 'Active listings',
      icon: (
        <svg
          className="h-5 w-5 text-brand-500"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={1.5}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M20.25 7.5l-.625 10.632a2.25 2.25 0 01-2.247 2.118H6.622a2.25 2.25 0 01-2.247-2.118L3.75 7.5M10 11.25h4M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125z"
          />
        </svg>
      ),
    },
    {
      label: 'Orders',
      value: orderCount ?? 0,
      description: 'Total orders',
      icon: (
        <svg
          className="h-5 w-5 text-brand-500"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={1.5}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M2.25 3h1.386c.51 0 .955.343 1.087.835l.383 1.437M7.5 14.25a3 3 0 00-3 3h15.75m-12.75-3h11.218c1.121 0 2.09-.773 2.21-1.886L21 5.25H6.727"
          />
        </svg>
      ),
    },
    {
      label: 'Revenue',
      value: formattedRevenue,
      description: 'Verified payments excluding refunded orders',
      icon: (
        <svg
          className="h-5 w-5 text-brand-500"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={1.5}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M12 6v12m-3-2.818l.879.659c1.171.879 3.07.879 4.242 0 1.172-.879 1.172-2.303 0-3.182C13.536 12.219 12.768 12 12 12c-.725 0-1.45-.22-2.003-.659-1.106-.879-1.106-2.303 0-3.182s2.9-.879 4.006 0l.415.33M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
          />
        </svg>
      ),
    },
  ];

  return (
    <div className="min-w-0 space-y-8 [overflow-wrap:anywhere]">
      {/* Welcome header */}
      <div>
        <h1 className="font-display text-2xl font-bold text-foreground">
          Welcome back, {store.name}
        </h1>
        <p className="mt-1 text-sm text-muted">
          {store.is_active ? (
            'Your store is active. Listings can take a short time to refresh.'
          ) : (
            <>
              Your store is hidden. Activate it in{' '}
              <Link href="/dashboard/settings" className="font-semibold text-brand-600 underline">
                Store Settings
              </Link>{' '}
              to make it visible.
            </>
          )}
        </p>
      </div>

      {/* Stats cards */}
      <div className="grid gap-4 sm:grid-cols-3">
        {stats.map((stat) => (
          <ShadcnCard key={stat.label}>
            <ShadcnCardContent className="p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium text-muted">{stat.label}</p>
                  <p className="mt-1 text-2xl font-bold text-foreground">{stat.value}</p>
                  <p className="mt-0.5 text-xs text-muted">{stat.description}</p>
                </div>
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50">
                  {stat.icon}
                </div>
              </div>
            </ShadcnCardContent>
          </ShadcnCard>
        ))}
      </div>

      {/* Store info card */}
      <ShadcnCard>
        <ShadcnCardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <ShadcnCardTitle>{store.name}</ShadcnCardTitle>
              <ShadcnCardDescription>Storefront path · /stores/{store.slug}</ShadcnCardDescription>
            </div>
            <div className="flex items-center gap-2">
              <ShadcnBadge variant={store.is_active ? 'success' : 'secondary'}>
                {store.is_active ? 'Active' : 'Inactive'}
              </ShadcnBadge>
              <ShadcnBadge variant="default">{store.store_type}</ShadcnBadge>
            </div>
          </div>
        </ShadcnCardHeader>
        <ShadcnCardContent>
          <div className="grid gap-4 text-sm sm:grid-cols-3">
            <div>
              <p className="font-medium text-muted">Created</p>
              <p className="mt-0.5 text-foreground">
                {new Date(store.created_at).toLocaleDateString('en-US', {
                  year: 'numeric',
                  month: 'long',
                  day: 'numeric',
                })}
              </p>
            </div>
            <div>
              <p className="font-medium text-muted">Verification</p>
              <p className="mt-0.5">
                <ShadcnBadge
                  variant={
                    vendorProfile.verification_status === 'Verified'
                      ? 'success'
                      : vendorProfile.verification_status === 'Pending'
                        ? 'warning'
                        : 'secondary'
                  }
                >
                  {vendorProfile.verification_status}
                </ShadcnBadge>
              </p>
            </div>
            <div>
              <p className="font-medium text-muted">Products</p>
              <p className="mt-0.5 text-foreground">{productCount ?? 0} listed</p>
            </div>
          </div>
        </ShadcnCardContent>
      </ShadcnCard>
    </div>
  );
}
