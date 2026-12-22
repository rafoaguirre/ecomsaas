'use client';

import { runtimeValue } from '@ecomsaas/api-client';
import { createBrowserClient } from '@supabase/ssr';

let client: ReturnType<typeof createBrowserClient> | undefined;

export function createClient() {
  if (!client) {
    client = createBrowserClient(
      runtimeValue('SUPABASE_URL')!,
      runtimeValue('SUPABASE_ANON_KEY')!,
      { cookieOptions: { name: 'ecom-storefront-session' }, auth: { detectSessionInUrl: false } }
    );
  }
  return client;
}
