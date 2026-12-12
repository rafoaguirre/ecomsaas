import { NextResponse } from 'next/server';
import { authRedirect } from '@ecomsaas/api-client';
import { createClient } from '@/lib/supabase/server';

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const site = process.env.NEXT_PUBLIC_SITE_URL || origin;
  const code = searchParams.get('code');
  const next = searchParams.get('next') ?? '/';

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(authRedirect(site, next));
    }
  }

  return NextResponse.redirect(authRedirect(site, '/login?error=Could+not+verify+account'));
}
