'use server';

import { revalidatePath } from 'next/cache';
import { getStoreIdForAction } from '@/lib/auth';
import { serverApi } from '@/lib/server-api-client';
import { readInventory } from '@/lib/inventory';
import { imageHint, productBody } from '@/lib/product-image';
import { ApiError } from '@ecomsaas/api-client';
import { readPrice, parseTags, productPatch, type ProductData } from '@/lib/product-utils';

export type ProductState = { error?: string; success?: string; conflict?: boolean } | null;

function imageFailure(error: unknown, body: unknown) {
  if (!(body instanceof FormData) || !(error instanceof ApiError)) return;
  if (error.status === 503)
    return { error: 'Image storage is unavailable. Try again or clear the selection.' };
  if (error.status === 400 || error.status === 413)
    return { error: 'Check the product details and image. ' + imageHint };
  return undefined;
}

export async function createProduct(
  _prev: ProductState,
  formData: FormData
): Promise<ProductState> {
  const result = await getStoreIdForAction();
  if ('error' in result) return { error: result.error };

  const name = formData.get('name') as string;
  const description = formData.get('description') as string;
  const availability = (formData.get('availability') as string) || 'AVAILABLE';
  const tagsRaw = formData.get('tags') as string;

  const price = readPrice(formData);
  if ('error' in price) return price;

  const stock = readInventory(formData);
  if ('error' in stock) return stock;

  const request = productBody(formData, {
    storeId: result.storeId,
    name,
    description: description || undefined,
    price,
    availability,
    tags: parseTags(tagsRaw),
    ...stock,
  });
  if ('error' in request) return request;
  try {
    await serverApi.post('/api/v1/products', request.body);
  } catch (error) {
    return (
      imageFailure(error, request.body) ?? {
        error: 'Could not create this product. Review the details and try again.',
      }
    );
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
  const availability = (formData.get('availability') as string) || 'AVAILABLE';
  const isActive = formData.get('isActive') === 'on';
  const tagsRaw = formData.get('tags') as string;

  const price = readPrice(formData, original);
  if ('error' in price) return price;

  const stock = readInventory(formData, original.inventory);
  if ('error' in stock) return stock;

  const request = productBody(
    formData,
    productPatch(original, {
      name,
      description,
      price,
      availability,
      tags: parseTags(tagsRaw),
      isActive,
      ...stock,
    }),
    original
  );
  if ('error' in request) return request;
  try {
    await serverApi.put(`/api/v1/products/${original.id}`, request.body);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409)
      return { conflict: true, error: 'This product changed. Reload and review your edits.' };
    return (
      imageFailure(error, request.body) ?? {
        error: 'Could not save this product. Review the details and try again.',
      }
    );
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
