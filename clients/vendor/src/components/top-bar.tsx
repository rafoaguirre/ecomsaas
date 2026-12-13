'use client';

import { ShadcnButton } from '@ecomsaas/ui/shadcn';
import { VendorMobileMenu } from './sidebar';
import { logout } from '@/app/(auth)/actions';

export function TopBar({ email, businessName }: { email: string; businessName: string }) {
  return (
    <header className="relative z-30 flex h-16 shrink-0 items-center gap-2 print:hidden border-b border-border bg-white px-3 sm:px-6">
      <VendorMobileMenu />
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-sm font-semibold text-foreground">
          {businessName || 'My Store'}
        </h2>
      </div>
      <div className="flex shrink-0 items-center gap-4">
        <span className="hidden max-w-60 truncate text-sm text-muted lg:block">{email}</span>
        <form action={logout}>
          <ShadcnButton type="submit" variant="ghost" size="sm">
            Sign Out
          </ShadcnButton>
        </form>
      </div>
    </header>
  );
}
