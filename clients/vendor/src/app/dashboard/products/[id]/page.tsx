import { createHash } from 'node:crypto';
import { imageUploadsEnabled } from '@/lib/image-uploads';
import { CatalogThumbnail } from '../catalog-thumbnail';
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
    .select(
      'id,name,slug,description,price_amount,price_currency,availability,is_active,tags,inventory,images,updated_at'
    )
    .eq('id', id)
    .eq('store_id', storeId)
    .maybeSingle();
  if (error) throw new Error('Product detail unavailable');

  if (!product) notFound();

  const { images, ...details } = product;
  const gallery = Array.isArray(images) ? images : [];
  const imageVersion = createHash('sha256').update(JSON.stringify(gallery)).digest('hex');

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-gray-900">Edit product</h1>
        <p className="text-sm text-gray-500">Update product details</p>
      </div>
      <ProductForm
        key={product.updated_at}
        product={{ ...details, imageVersion }}
        uploadsEnabled={await imageUploadsEnabled()}
        currentImage={
          gallery.some((image) => typeof image?.src === 'string') ? (
            <CatalogThumbnail images={gallery} size={112} alt="Current product image" />
          ) : undefined
        }
      />
    </div>
  );
}
