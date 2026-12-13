import { notFound } from 'next/navigation';
import { createClient } from './supabase/server';
import { requireStoreId } from './auth';
import type { FulfillmentInfoResponse } from '@ecomsaas/contracts';

async function scopedOrder<Fields extends string>(id: string, projection: Fields) {
  const storeId = await requireStoreId();
  const supabase = await createClient();
  const { data: order, error } = await supabase
    .from('orders')
    .select(projection)
    .eq('id', id)
    .eq('store_id', storeId)
    .maybeSingle();
  if (error) throw new Error('Order detail unavailable');
  if (!order) notFound();
  return order;
}
function view<T extends { fulfillment?: unknown }>(order: T) {
  const fulfillment = (order.fulfillment ?? {}) as Partial<FulfillmentInfoResponse>;
  return { order, fulfillment };
}
export async function vendorOrder(id: string) {
  return view(await scopedOrder(id, '*,order_items(*)'));
}
export async function packingSlip(id: string) {
  return view(
    await scopedOrder(
      id,
      'reference_id,created_at,fulfillment,order_items(id,product_name,variant_name,quantity),stores!inner(name,email,address)'
    )
  );
}
