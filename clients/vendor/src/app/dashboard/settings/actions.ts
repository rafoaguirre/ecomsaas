'use server';
import { revalidatePath } from 'next/cache';
import { serverApi } from '@/lib/server-api-client';
import {
  readStoreForm,
  fieldFailure,
  storeFailure,
  storePatch,
  type Store,
  type StoreResult,
} from '@/lib/store-form';
import { getStoreIdForAction } from '@/lib/auth';
export async function updateStore(original: Store, data: FormData): Promise<StoreResult> {
  const { fields, payload } = readStoreForm(data, 'settings');
  if (Object.keys(fields).length) return fieldFailure(fields);
  const result = await getStoreIdForAction();
  if ('error' in result)
    return { error: result.error, signIn: result.error === 'Not authenticated.' };
  if (result.storeId !== original.id || result.storeId !== data.get('storeId'))
    return { error: 'Your active store changed. Reload before editing.' };
  try {
    const patch = storePatch(original, payload);
    if (Object.keys(patch.expected).length)
      await serverApi.put('/api/v1/stores/' + result.storeId, patch);
  } catch (error) {
    return storeFailure(error);
  }
  revalidatePath('/dashboard', 'layout');
  return { success: 'Store settings saved. Blank contact fields keep their saved values.' };
}
