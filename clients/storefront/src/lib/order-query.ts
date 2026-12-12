import { redirect, notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
export async function customerOrder(id: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login?next=/orders');

  const { data: order, error } = await supabase
    .from('orders')
    .select('*, order_items(*), stores(name, email, address)')
    .eq('id', id)
    .eq('user_id', user.id)
    .maybeSingle();
  if (error) throw new Error('Order detail unavailable');

  if (!order) notFound();

  const storeRaw = order.stores as unknown as
    | { name: string; email: string | null; address: Record<string, string> }
    | { name: string; email: string | null; address: Record<string, string> }[];
  const store = Array.isArray(storeRaw)
    ? (storeRaw[0] ?? { name: 'Unknown', email: null, address: {} })
    : (storeRaw ?? { name: 'Unknown', email: null, address: {} });

  return { order, store, user };
}
