import { publicVisitor } from '@/lib/portfolio/audience';
import { portfolioSettings } from '@/lib/portfolio/gateway';
import { publicSettings, runtimeValue } from '@ecomsaas/api-client';
import type { Metadata } from 'next';
import { Toaster } from 'sonner';
import { QueryProvider } from '@/lib/providers';
import { Header } from '@/components/header';
import { Footer } from '@/components/footer';
import { CartProvider } from '@/lib/cart-provider';
import { cartKey, shopper } from '@/lib/cart-scope';
import { createClient } from '@/lib/supabase/server';
import './globals.css';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'EcomSaaS Marketplace',
  description:
    'Discover and shop from our curated marketplace of vendor stores. Multi-vendor e-commerce powered by EcomSaaS.',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const demo = await publicVisitor();
  const {
    data: { user },
    error,
  } = demo ? { data: { user: null }, error: null } : await (await createClient()).auth.getUser();
  const siteKey = demo ? portfolioSettings().siteKey : undefined;
  // A 404 can remount the header before the browser settings script exists.
  const vendorUrl = demo
    ? undefined
    : (runtimeValue('VENDOR_URL') ??
      (runtimeValue('SITE_URL')?.startsWith('http://localhost:')
        ? 'http://localhost:3002'
        : undefined));
  const scope = shopper(user, error);
  return (
    <html lang="en">
      <head>
        <script
          id="ecomsaas-public-settings"
          type="application/json"
          dangerouslySetInnerHTML={{
            __html: demo ? JSON.stringify({ IMAGE_ORIGINS: [] }) : publicSettings(),
          }}
        />
      </head>
      <body className="flex min-h-screen flex-col bg-background" suppressHydrationWarning>
        <QueryProvider>
          <CartProvider key={cartKey(scope)} initial={scope} demoSiteKey={siteKey}>
            {demo && (
              <div
                data-portfolio="demo"
                className="bg-brand-700 px-4 py-2 text-center text-sm text-white"
              >
                Portfolio demo · Explore the shops and try checkout. No orders or payments are made.
              </div>
            )}
            <Header user={user ? { email: user.email } : null} vendorUrl={vendorUrl} />
            <main className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</main>
          </CartProvider>
          <Footer vendorUrl={vendorUrl} />
        </QueryProvider>
        <Toaster position="top-right" richColors closeButton />
      </body>
    </html>
  );
}
