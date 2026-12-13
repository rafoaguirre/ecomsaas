'use client';

import { ShadcnButton, buttonVariants } from '@ecomsaas/ui/shadcn';
import { MobileMenu } from '@ecomsaas/ui/mobile-menu';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { logout } from '@/app/(auth)/actions';
import { Logo } from '@/components/logo';
import { CartButton } from '@/components/cart-button';

function StoreLinks({ signedIn }: { signedIn: boolean }) {
  const path = usePathname();
  function link(href: string, title: string) {
    const active = path === href || (href !== '/' && path.startsWith(href + '/'));
    return (
      <Link
        href={href}
        aria-current={active ? 'page' : undefined}
        className="block rounded-md px-4 py-3 text-sm font-medium text-muted hover:text-foreground aria-[current=page]:text-brand-700 md:p-0"
      >
        {title}
      </Link>
    );
  }
  return (
    <>
      {link('/', 'Marketplace')}
      {link('/stores', 'All Stores')}
      {signedIn && link('/orders', 'My Orders')}
    </>
  );
}

export function Header({ user }: { user: { email?: string } | null }) {
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-white/95 backdrop-blur print:hidden">
      <div className="mx-auto flex min-h-16 max-w-7xl items-center justify-between gap-2 px-2 sm:px-6">
        <MobileMenu key={usePathname()} className="shrink-0 md:hidden">
          <nav className="p-2">
            <StoreLinks signedIn={!!user} />
          </nav>
        </MobileMenu>
        <Logo compact />
        <nav className="hidden items-center gap-6 md:flex">
          <StoreLinks signedIn={!!user} />
        </nav>
        <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-3">
          <CartButton />
          {user ? (
            <>
              <span className="hidden max-w-48 truncate text-sm text-muted lg:inline">
                {user.email}
              </span>
              <form action={logout}>
                <ShadcnButton type="submit" variant="secondary" size="sm">
                  Sign Out
                </ShadcnButton>
              </form>
            </>
          ) : (
            <>
              <Link href="/login" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
                Sign In
              </Link>
              <Link href="/register" className={buttonVariants({ size: 'sm' })}>
                Register
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
