'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getAuthUser } from '@/lib/auth';
import { serverApi } from '@/lib/server-api-client';
import { readStoreForm, fieldFailure, storeFailure, type StoreResult } from '@/lib/store-form';
export async function createStore(data: FormData): Promise<StoreResult> {
  await getAuthUser();
  const { fields, payload } = readStoreForm(data, 'create');
  if (Object.keys(fields).length) return fieldFailure(fields);
  try {
    await serverApi.post('/api/v1/onboarding/store', payload);
  } catch (error) {
    return storeFailure(error);
  }
  revalidatePath('/', 'layout');
  redirect('/dashboard');
}
