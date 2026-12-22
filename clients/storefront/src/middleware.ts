import { webAudience } from '@ecomsaas/api-client/access';
import { publicRequest, deny } from '@/lib/portfolio/gateway';
import { imageOrigins, runtimeValue } from '@ecomsaas/api-client';
import { paymentReturn } from './lib/payment-return';
import { NextResponse, type NextRequest } from 'next/server';
import { updateSession } from '@/lib/supabase/middleware';

export async function middleware(request: NextRequest) {
  // Next's local image optimizer performs a hostless subrequest. These bundled assets
  // are public in both profiles and contain no per-session or catalog response data.
  const path = request.nextUrl.pathname;
  if (/^\/catalog\/[a-z-]{1,64}\.webp$/.test(path) && ['GET', 'HEAD'].includes(request.method))
    return NextResponse.next();
  const audience = await webAudience(request.headers, 'storefront');
  if (audience === 'deny') return deny();
  if (audience === 'public') return publicRequest(request);
  const response = await sessionResponse(request);
  // Also constrain browser redirects from an approved image host.
  response.headers.set('Content-Security-Policy', ["img-src 'self'", ...imageOrigins()].join(' '));
  return response;
}

async function sessionResponse(request: NextRequest) {
  if (request.nextUrl.pathname !== '/checkout/confirmation') return updateSession(request);
  const params = paymentReturn(request.nextUrl.searchParams);
  const search = params.size ? '?' + params.toString() : '';
  const response =
    search === request.nextUrl.search
      ? await updateSession(request)
      : NextResponse.redirect(
          new URL(
            '/checkout/confirmation' + search,
            runtimeValue('SITE_URL') || request.nextUrl.origin
          ),
          303
        );
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)'],
};
