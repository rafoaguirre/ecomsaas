import { ShadcnButton } from '@ecomsaas/ui/shadcn';
import { logout } from '@/app/(auth)/actions';

export function VendorSignOut() {
  return (
    <form action={logout}>
      <ShadcnButton type="submit" variant="ghost" size="sm">
        Sign Out
      </ShadcnButton>
    </form>
  );
}
