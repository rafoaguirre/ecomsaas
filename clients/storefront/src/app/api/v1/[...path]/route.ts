import { webAudience } from '@ecomsaas/api-client/access';
import { serverApiOrigin } from '@ecomsaas/api-client';

// Only the browser checkout endpoints cross the storefront origin. No cookies,
// Access credentials, host headers, webhook signatures or upstream redirects.
const lookup = /^\/api\/v1\/(orders\/[\w-]+|stores\/[\w-]+\/checkout\/[\w-]+)$/;
const checkout = /^\/api\/v1\/stores\/[\w-]+\/checkout(\/[\w-]+\/(cancel|recover|resume))?$/;

async function forward(request: Request) {
  if ((await webAudience(request.headers, 'storefront')) !== 'private')
    return new Response(null, { status: 403 });
  const { pathname, search } = new URL(request.url);
  const post = request.method === 'POST';
  if (search || !(post ? checkout : lookup).test(pathname))
    return new Response(null, { status: 404 });
  const token = request.headers.get('authorization');
  if (!token || !/^Bearer [\w.-]+$/.test(token)) return new Response(null, { status: 401 });
  if (post && request.headers.get('content-type')?.split(';')[0] !== 'application/json')
    return new Response(null, { status: 415 });
  try {
    const options: RequestInit & { duplex: 'half' } = {
      method: request.method,
      headers: { authorization: token, 'content-type': 'application/json' },
      body: post ? request.body : null,
      duplex: 'half',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(30000)]),
    };
    const response = await fetch(serverApiOrigin() + pathname, options);
    if (!response.headers.get('content-type')?.startsWith('application/json'))
      return new Response(null, { status: 502 });
    return new Response(response.body, {
      status: response.status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
    });
  } catch {
    return new Response(null, { status: 502 });
  }
}

export { forward as GET, forward as POST };
