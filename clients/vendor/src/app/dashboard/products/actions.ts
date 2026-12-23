'use server';

import { revalidatePath } from 'next/cache';
import { getStoreIdForAction } from '@/lib/auth';
import { serverApi } from '@/lib/server-api-client';
import { readInventory } from '@/lib/inventory';
import { ApiError } from '@ecomsaas/api-client';
import { parsePriceToCents, parseTags, productPatch, type ProductData } from '@/lib/product-utils';

export type ProductState = { error?: string; success?: string; conflict?: boolean } | null;

export async function createProduct(
  _prev: ProductState,
  formData: FormData
): Promise<ProductState> {
  const result = await getStoreIdForAction();
  if ('error' in result) return { error: result.error };

  const name = formData.get('name') as string;
  const description = formData.get('description') as string;
  const priceStr = formData.get('price') as string;
  const currency = (formData.get('currency') as string) || 'USD';
  const availability = (formData.get('availability') as string) || 'AVAILABLE';
  const tagsRaw = formData.get('tags') as string;

  const priceAmount = parsePriceToCents(priceStr);
  if (isNaN(priceAmount) || priceAmount <= 0) {
    return { error: 'Price must be greater than 0.' };
  }

  const stock = readInventory(formData);
  if ('error' in stock) return stock;

  try {
    await serverApi.post('/api/v1/products', {
      storeId: result.storeId,
      name,
      description: description || undefined,
      price: { amount: String(priceAmount), currency },
      availability,
      tags: parseTags(tagsRaw),
      ...stock,
    });
  } catch {
    return { error: 'Could not create this product. Review the details and try again.' };
  }

  revalidatePath('/dashboard/products');
  return { success: 'Product created successfully.' };
}

export async function updateProduct(
  original: ProductData,
  _prev: ProductState,
  formData: FormData
): Promise<ProductState> {
  const result = await getStoreIdForAction();
  if ('error' in result) return { error: result.error };

  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(original.id))
    return { error: 'Invalid product.' };
  const name = formData.get('name') as string;
  const description = formData.get('description') as string;
  const priceStr = formData.get('price') as string;
  const currency = (formData.get('currency') as string) || 'USD';
  const availability = (formData.get('availability') as string) || 'AVAILABLE';
  const isActive = formData.get('isActive') === 'on';
  const tagsRaw = formData.get('tags') as string;

  const priceAmount = parsePriceToCents(priceStr);
  if (isNaN(priceAmount) || priceAmount <= 0) {
    return { error: 'Price must be greater than 0.' };
  }

  const stock = readInventory(formData, original.inventory);
  if ('error' in stock) return stock;

  try {
    await serverApi.put(
      `/api/v1/products/${original.id}`,
      productPatch(original, {
        name,
        description,
        price: { amount: String(priceAmount), currency },
        availability,
        tags: parseTags(tagsRaw),
        isActive,
        ...stock,
      })
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 409)
      return { conflict: true, error: 'This product changed. Reload and review your edits.' };
    return { error: 'Could not save this product. Review the details and try again.' };
  }

  revalidatePath(`/dashboard/products/${original.id}`);
  revalidatePath('/dashboard/products');
  return { success: 'Product updated.' };
}

export async function deleteProduct(productId: string): Promise<ProductState> {
  const result = await getStoreIdForAction();
  if ('error' in result) return { error: result.error };

  try {
    await serverApi.delete(`/api/v1/products/${productId}`);
  } catch {
    return { error: 'Could not delete this product. Try again.' };
  }

  revalidatePath('/dashboard/products');
  return { success: 'Product deleted.' };
}
