import { webAudience } from '@ecomsaas/api-client/access';
import { type NextRequest } from 'next/server';
import { vendorImagePolicy } from '@/lib/catalog-image';
import { updateSession } from '@/lib/supabase/middleware';

export async function middleware(request: NextRequest) {
  if ((await webAudience(request.headers, 'vendor')) !== 'private')
    return new Response(null, { status: 403 });
  const response = await updateSession(request);
  // Constrain redirects from trusted image hosts, including in the editor.
  response.headers.set('Content-Security-Policy', vendorImagePolicy());
  return response;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimization)
     * - favicon.ico, sitemap.xml, robots.txt
     */
    '/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)',
  ],
};
