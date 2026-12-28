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
    .select('*, order_items(*), buyer_store')
    .eq('id', id)
    .eq('user_id', user.id)
    .maybeSingle();
  if (error) throw new Error('Order detail unavailable');

  if (!order) notFound();

  const store = order.buyer_store as {
    name: string;
    email: string | null;
    address: Record<string, string>;
  } | null;
  if (!store) throw new Error('Order store unavailable');

  return { order, store, user };
}
