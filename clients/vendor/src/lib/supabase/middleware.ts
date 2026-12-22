import { runtimeValue } from '@ecomsaas/api-client';
import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    runtimeValue('SUPABASE_URL')!,
    runtimeValue('SUPABASE_ANON_KEY')!,
    {
      cookieOptions: { name: 'ecom-vendor-session' },
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Refresh the auth token — important for Server Components
  await supabase.auth.getUser();

  return supabaseResponse;
}
