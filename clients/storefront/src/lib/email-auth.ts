import { createEmailAuth } from '@ecomsaas/api-client';
import { cookies } from 'next/headers';
import { createClient } from './supabase/server';

export async function emailAuth() {
  const { auth } = await createClient();
  return createEmailAuth({
    auth,
    role: 'Customer',
    site: process.env.NEXT_PUBLIC_SITE_URL,
    api: process.env.NEXT_PUBLIC_API_URL,
    cookies: await cookies(),
  });
}
