import { publicSettings } from '@ecomsaas/api-client';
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
  const {
    data: { user },
    error,
  } = await (await createClient()).auth.getUser();
  const scope = shopper(user, error);
  return (
    <html lang="en">
      <head>
        <script
          id="ecomsaas-public-settings"
          type="application/json"
          dangerouslySetInnerHTML={{ __html: publicSettings() }}
        />
      </head>
      <body className="flex min-h-screen flex-col bg-background" suppressHydrationWarning>
        <QueryProvider>
          <CartProvider key={cartKey(scope)} initial={scope}>
            <Header user={user ? { email: user.email } : null} />
            <main className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</main>
          </CartProvider>
          <Footer />
        </QueryProvider>
        <Toaster position="top-right" richColors closeButton />
      </body>
    </html>
  );
}
