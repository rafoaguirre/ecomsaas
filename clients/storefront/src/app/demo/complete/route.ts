import { webAudience } from '@ecomsaas/api-client/access';
import { portfolioSettings, deny } from '@/lib/portfolio/gateway';

async function token(request: Request) {
  if (!request.body || Number(request.headers.get('content-length')) > 2048) return;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let result = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return result;
      if (result.length + value.length > 2048 || value.some((byte) => byte < 33 || byte > 126))
        return;
      result += decoder.decode(value);
    }
  } finally {
    await reader.cancel();
  }
}

// Only a Turnstile token is accepted. No order, personal information or payment payload.
export async function POST(request: Request) {
  if (
    (await webAudience(request.headers, 'storefront')) !== 'public' ||
    request.headers.get('origin') !== process.env.PUBLIC_STOREFRONT_ORIGIN ||
    request.headers.get('content-type') !== 'text/plain' ||
    request.headers.has('next-action')
  )
    return deny();
  try {
    const { secret } = portfolioSettings();
    const response = await token(request);
    if (!response) return deny(400);
    const result = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret, response }),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    if (!result.ok) return deny(503);
    const check = await result.json();
    if (
      check.success !== true ||
      check.hostname !== request.headers.get('host') ||
      check.action !== 'portfolio_checkout'
    )
      return deny();
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return deny(503);
  }
}
