import { requirePrivate } from '../portfolio/audience';
import { runtimeValue } from '@ecomsaas/api-client';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';

export async function createClient() {
  await requirePrivate();
  const cookieStore = await cookies();

  return createServerClient(runtimeValue('SUPABASE_URL')!, runtimeValue('SUPABASE_ANON_KEY')!, {
    cookieOptions: { name: 'ecom-storefront-session' },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // setAll is called from a Server Component — ignore.
        }
      },
    },
  });
}
