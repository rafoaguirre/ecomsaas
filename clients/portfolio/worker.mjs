const policy = [
  "default-src 'none'",
  "script-src 'self' https://challenges.cloudflare.com",
  'frame-src https://challenges.cloudflare.com',
  "connect-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join('; ');

function reply(status, body = null, type = 'text/plain') {
  const headers = new Headers({
    'Content-Security-Policy': policy,
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (status === 429) headers.set('Retry-After', '60');
  return new Response(body, { status, headers });
}

// Reject swapped keys and test credentials. Only the public key goes to the browser.
function configured(env) {
  return (
    typeof env.TURNSTILE_SITE_KEY === 'string' &&
    typeof env.TURNSTILE_SECRET_KEY === 'string' &&
    /^0x[A-Za-z0-9_-]{22,23}$/.test(env.TURNSTILE_SITE_KEY) &&
    /^0x[A-Za-z0-9_-]{30,126}$/.test(env.TURNSTILE_SECRET_KEY) &&
    typeof env.ASSETS?.fetch === 'function' &&
    typeof env.BROWSE_LIMIT?.limit === 'function' &&
    typeof env.CHECKOUT_LIMIT?.limit === 'function'
  );
}

async function readToken(request) {
  if (!request.body || Number(request.headers.get('content-length')) > 2048) return;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let token = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return token;
      if (token.length + value.length > 2048 || value.some((byte) => byte < 33 || byte > 126))
        return;
      token += decoder.decode(value);
    }
  } finally {
    await reader.cancel();
  }
}

async function checkout(request, env, url, key, verify) {
  if (request.headers.get('origin') !== url.origin) return reply(403);
  if (request.headers.get('content-type') !== 'text/plain') return reply(415);
  if ((await env.CHECKOUT_LIMIT.limit({ key })).success !== true) return reply(429);
  const token = await readToken(request);
  if (!token) return reply(400);

  // No payment, inventory, identity or order service is reachable from this handler.
  const result = await verify('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token }),
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!result.ok) return reply(503);
  const { success, hostname, action } = await result.json();
  if (success !== true || hostname !== url.hostname || action !== 'portfolio_checkout') {
    return reply(403);
  }
  return reply(204);
}

export function createHandler(stores, verify = fetch) {
  const assets = new Map([
    ['/', 'text/html; charset=utf-8'],
    ['/app.js', 'text/javascript'],
    ['/cart.js', 'text/javascript'],
    ['/style.css', 'text/css'],
    ['/catalog.json', 'application/json'],
  ]);

  for (const store of stores) {
    for (const item of [store, ...store.products]) {
      assets.set('/catalog/' + item.slug + '.webp', 'image/webp');
    }
  }

  return async function handle(request, env) {
    try {
      const url = new URL(request.url);
      if (url.protocol !== 'https:' || url.port || url.origin !== env.PORTFOLIO_ORIGIN)
        return reply(403);
      const key = request.headers.get('cf-connecting-ip');
      if (!configured(env) || !key) return reply(503);
      if ((await env.BROWSE_LIMIT.limit({ key })).success !== true) return reply(429);

      const path = url.pathname;
      if (url.search) return reply(404);
      if (path === '/checkout' && request.method === 'POST') {
        return await checkout(request, env, url, key, verify);
      }
      if (!['GET', 'HEAD'].includes(request.method)) return reply(405);
      const head = request.method === 'HEAD';
      if (path === '/settings.json') {
        const settings = JSON.stringify({ siteKey: env.TURNSTILE_SITE_KEY });
        return reply(200, head ? null : settings, 'application/json');
      }
      const type = assets.get(path);
      if (!type) return reply(404);
      // Do not forward inbound cookies, authentication headers, or asset redirects.
      const resource = await env.ASSETS.fetch(
        new Request(url, { method: request.method, redirect: 'manual' })
      );
      if (resource.status !== 200) return reply(404);
      return reply(200, head ? null : resource.body, type);
    } catch {
      return reply(503);
    }
  };
}
