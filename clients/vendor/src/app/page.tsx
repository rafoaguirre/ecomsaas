import { redirect } from 'next/navigation';
import { requireVendorContext } from '@/lib/auth';
export default async function RootPage() {
  await requireVendorContext();
  redirect('/dashboard');
}
