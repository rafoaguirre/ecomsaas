import { createEmailAuth, serverApiOrigin, runtimeValue } from '@ecomsaas/api-client';
import { cookies } from 'next/headers';
import { createClient } from './supabase/server';

export async function emailAuth() {
  const { auth } = await createClient();
  return createEmailAuth({
    auth,
    role: 'Customer',
    site: runtimeValue('SITE_URL'),
    api: serverApiOrigin(),
    cookies: await cookies(),
  });
}
