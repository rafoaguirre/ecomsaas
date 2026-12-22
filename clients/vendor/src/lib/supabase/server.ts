import { runtimeValue } from '@ecomsaas/api-client';
import { createServerClient } from '@supabase/ssr';
import { privateOnly, webAudience } from '@ecomsaas/api-client/access';
import { notFound } from 'next/navigation';
import { cookies, headers } from 'next/headers';

export async function createClient() {
  if (
    (!privateOnly() || process.env.WEB_RUNTIME === 'test') &&
    (await webAudience(await headers(), 'vendor')) !== 'private'
  )
    notFound();
  const cookieStore = await cookies();

  return createServerClient(runtimeValue('SUPABASE_URL')!, runtimeValue('SUPABASE_ANON_KEY')!, {
    cookieOptions: { name: 'ecom-vendor-session' },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // setAll is called from a Server Component — ignore.
          // Middleware will refresh the session on the next request.
        }
      },
    },
  });
}
