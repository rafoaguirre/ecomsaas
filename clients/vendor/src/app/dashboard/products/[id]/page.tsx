import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { requireStoreId } from '@/lib/auth';
import { ProductForm } from '../product-form';

export default async function EditProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const storeId = await requireStoreId();
  const supabase = await createClient();

  const { data: product, error } = await supabase
    .from('products')
    .select('*')
    .eq('id', id)
    .eq('store_id', storeId)
    .maybeSingle();
  if (error) throw new Error('Product detail unavailable');

  if (!product) notFound();

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-gray-900">Edit product</h1>
        <p className="text-sm text-gray-500">Update product details</p>
      </div>
      <ProductForm product={product} />
    </div>
  );
}
