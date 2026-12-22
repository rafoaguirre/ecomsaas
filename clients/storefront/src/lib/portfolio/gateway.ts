import { NextResponse, type NextRequest } from 'next/server';

export function portfolioSettings() {
  const siteKey = process.env.TURNSTILE_SITE_KEY;
  const secret = process.env.TURNSTILE_SECRET_KEY;
  const key = process.env.PORTFOLIO_INTERNAL_KEY;
  const api = process.env.INTERNAL_API_URL;
  if (
    !siteKey ||
    !/^0x[A-Za-z0-9_-]{22,23}$/.test(siteKey) ||
    !secret ||
    !/^0x[A-Za-z0-9_-]{30,126}$/.test(secret) ||
    !key ||
    !/^[a-f0-9]{64}$/.test(key) ||
    !api ||
    !/^https?:\/\/[a-z0-9.-]+(:\d+)?$/.test(api)
  ) {
    throw new Error('Portfolio settings unavailable');
  }
  return { siteKey, secret, key, api };
}

export function internal(path: 'catalog' | 'limit', extra: Record<string, string> = {}) {
  const { api, key } = portfolioSettings();
  return fetch(api + '/internal/portfolio/' + path, {
    method: path === 'catalog' ? 'GET' : 'POST',
    headers: { ...extra, 'x-portfolio-key': key },
    redirect: 'error',
    signal: AbortSignal.timeout(4500),
    cache: 'no-store',
  });
}

export function deny(status = 403) {
  return new Response(null, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      ...(status === 429 ? { 'Retry-After': '60' } : {}),
    },
  });
}

function operation({ method, nextUrl: { pathname, searchParams }, headers }: NextRequest) {
  if (searchParams.size > 4 || headers.has('next-action') || headers.has('x-http-method-override'))
    return;
  if (method === 'POST')
    return pathname === '/demo/complete' &&
      !searchParams.size &&
      Number(headers.get('content-length') ?? '0') <= 2048
      ? 'checkout'
      : undefined;
  if (method !== 'GET' && method !== 'HEAD') return;
  const list = pathname === '/' || pathname === '/stores';
  if (
    !list &&
    pathname !== '/checkout' &&
    !/^\/stores\/[a-z-]{1,64}(\/products\/[a-z-]{1,64})?$/.test(pathname)
  )
    return;
  for (const [name, value] of searchParams) {
    if (searchParams.getAll(name).length !== 1 || value.length > 80) return;
    if (name === '_rsc') continue;
    if (!list || !['storeType', 'offset', 'q'].includes(name)) return;
    if (name === 'offset' && !/^\d{1,3}$/.test(value)) return;
  }
  return searchParams.has('q') || searchParams.has('storeType') || searchParams.has('offset')
    ? 'search'
    : 'browse';
}

export async function publicRequest(request: NextRequest) {
  const action = operation(request);
  if (!action) return deny(404);
  const ip = request.headers.get('cf-connecting-ip');
  if (!ip || !/^[A-Fa-f0-9.:]{2,45}$/.test(ip)) return deny();
  try {
    const check = await internal('limit', { 'x-portfolio-ip': ip, 'x-portfolio-action': action });
    if (check.status !== 204) return deny(check.status === 429 ? 429 : 503);
  } catch {
    return deny(503);
  }
  const nonce = btoa(crypto.randomUUID());
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'nonce-" + nonce + "' https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    'frame-src https://challenges.cloudflare.com',
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  const headers = new Headers(request.headers);
  for (const name of [
    'cookie',
    'authorization',
    'cf-access-jwt-assertion',
    'cf-access-client-secret',
    'cf-access-client-id',
    'x-forwarded-host',
  ])
    headers.delete(name);
  headers.set('Content-Security-Policy', csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', csp);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  return response;
}
