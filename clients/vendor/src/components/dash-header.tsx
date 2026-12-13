import { requireVendorContext } from '@/lib/auth';
import { TopBar } from './top-bar';
export async function DashHeader() {
  const { user, store } = await requireVendorContext();
  return <TopBar email={user.email ?? ''} businessName={store.name} />;
}
