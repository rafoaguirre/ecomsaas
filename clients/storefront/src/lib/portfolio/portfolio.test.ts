import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '@/app/demo/complete/route';
import { POST as realCheckout } from '@/app/api/v1/[...path]/route';
import { createClient } from '@/lib/supabase/server';
import { createCartStore } from '@/lib/cart-store';
import { publicRequest } from './gateway';
import { completeDemo } from './complete-demo';

const demo = 'https://demo.example.test';
const headers = {
  host: 'demo.example.test',
  origin: demo,
  'content-type': 'text/plain',
  'cf-connecting-ip': '192.0.2.2',
};
vi.mock('next/headers', () => ({ headers: async () => new Headers(headers) }));
const submit = (body = 'fixture', extra = {}) =>
  POST(
    new Request(demo + '/demo/complete', {
      method: 'POST',
      headers: { ...headers, ...extra },
      body,
    })
  );
const fetcher = vi.fn();
beforeEach(() => {
  vi.stubGlobal('fetch', fetcher);
  vi.stubEnv('STOREFRONT_MODE', 'portfolio');
  vi.stubEnv('PUBLIC_STOREFRONT_ORIGIN', demo);
  vi.stubEnv('WEB_SITE_URL', 'https://shop.example.test');
  vi.stubEnv('WEB_VENDOR_URL', 'https://vendor.example.test');
  vi.stubEnv('CF_ACCESS_TEAM_URL', 'https://fixture.cloudflareaccess.com');
  vi.stubEnv('WEB_ACCESS_AUD', 'a'.repeat(64));
  vi.stubEnv('PORTFOLIO_INTERNAL_KEY', 'b'.repeat(64));
  vi.stubEnv('TURNSTILE_SECRET_KEY', '0x' + 's'.repeat(32));
  vi.stubEnv('TURNSTILE_SITE_KEY', '0x' + 'p'.repeat(22));
  vi.stubEnv('INTERNAL_API_URL', 'http://api:3000');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fetcher.mockReset();
});

it('rejects auth actions and commerce at the server even with middleware absent', async () => {
  await expect(createClient()).rejects.toThrow();
  const request = new Request(demo + '/api/v1/stores/shop/checkout', {
    method: 'POST',
    headers: { ...headers, authorization: 'Bearer fixture', 'content-type': 'application/json' },
  });
  expect((await realCheckout(request)).status).toBe(403);
  const cancellation = new Request(request.url + '/order/cancel', {
    method: 'POST',
    headers: request.headers,
  });
  expect((await realCheckout(cancellation)).status).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
});

it('forwards cancellation only as an authenticated private POST and strips unrelated headers', async () => {
  vi.stubEnv('STOREFRONT_MODE', 'private');
  vi.stubEnv('PUBLIC_STOREFRONT_ORIGIN', undefined);
  vi.stubEnv('WEB_RUNTIME', 'test');
  const path = '/api/v1/stores/shop/checkout/order/cancel';
  const send = (method: string, auth?: string) =>
    realCheckout(
      new Request('https://shop.example.test' + path, {
        method,
        headers: {
          host: 'shop.example.test',
          'content-type': 'application/json',
          cookie: 'unrelated=fixture',
          ...(auth ? { authorization: auth } : {}),
        },
      })
    );
  expect((await send('GET', 'Bearer fixture')).status).toBe(404);
  expect((await send('POST')).status).toBe(401);
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockResolvedValueOnce(Response.json({ kind: 'busy' }));
  const result = await send('POST', 'Bearer fixture');
  expect(await result.json()).toEqual({ kind: 'busy' });
  expect(result.headers.get('cache-control')).toContain('no-store');
  expect(fetcher).toHaveBeenCalledWith(
    'http://api:3000' + path,
    expect.objectContaining({
      method: 'POST',
      headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
      redirect: 'error',
    })
  );
});

it('checks origin, method, size, token bytes and configuration before verification', async () => {
  for (const input of ['', 'a'.repeat(2049), 'a b', 'a\nb', 'á'])
    expect((await submit(input)).status).toBe(400);
  for (const extra of [
    { origin: demo + '.example.test' },
    { host: 'shop.example.test' },
    { 'content-type': 'application/json' },
    { 'next-action': 'fixture' },
  ]) {
    expect((await submit('fixture', extra)).status).toBe(403);
  }
  vi.stubEnv('TURNSTILE_SECRET_KEY', undefined);
  expect((await submit()).status).toBe(503);
  expect(fetcher).not.toHaveBeenCalled();
});

it('only accepts a successful Turnstile check with matching hostname and action', async () => {
  const ok = { success: true, hostname: headers.host, action: 'portfolio_checkout' };
  for (const change of [
    { hostname: 'other.example.test' },
    { action: 'signup' },
    { success: false },
    { success: 'true' },
  ]) {
    fetcher.mockResolvedValueOnce(Response.json({ ...ok, ...change }));
    expect((await submit()).status).toBe(403);
  }
  fetcher.mockRejectedValueOnce(new Error('offline'));
  expect((await submit()).status).toBe(503);
  fetcher.mockResolvedValueOnce(Response.json(ok));
  const result = await submit('challenge', { cookie: 'private', authorization: 'Bearer fixture' });
  expect(result.status).toBe(204);
  for (const [url, options] of fetcher.mock.calls) {
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(options.headers).toBeUndefined();
    expect(options.redirect).toBe('error');
    expect([...options.body.keys()]).toEqual(['secret', 'response']);
  }
});

it('checks each dynamic request against the internal budget and strips sensitive headers', async () => {
  const req = (path: string, method = 'GET') =>
    new NextRequest(demo + path, {
      headers: {
        ...headers,
        cookie: 'session',
        authorization: 'Bearer fixture',
        'x-forwarded-for': '192.0.2.9',
      },
      method,
    });
  for (const path of [
    '/?q=' + 'a'.repeat(81),
    '/?offset=-1',
    '/?q=a&q=b',
    '/checkout?next=/login',
    '/orders',
    '/api/v1/anything',
    '/register',
  ]) {
    expect((await publicRequest(req(path))).status).toBe(404);
  }
  expect(fetcher).not.toHaveBeenCalled();
  for (const [path, action] of [
    ['/', 'browse'],
    ['/stores?q=tea', 'search'],
    ['/demo/complete', 'checkout'],
  ] as const) {
    fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const result = await publicRequest(req(path, action === 'checkout' ? 'POST' : 'GET'));
    expect(result.status).toBe(200);
    expect(result.headers.has('x-middleware-request-cookie')).toBe(false);
    expect(result.headers.has('x-middleware-request-authorization')).toBe(false);
    expect(fetcher).toHaveBeenLastCalledWith(
      'http://api:3000/internal/portfolio/limit',
      expect.objectContaining({
        headers: {
          'x-portfolio-key': 'b'.repeat(64),
          'x-portfolio-ip': headers['cf-connecting-ip'],
          'x-portfolio-action': action,
        },
      })
    );
  }
  fetcher.mockResolvedValueOnce(new Response(null, { status: 429 }));
  expect((await publicRequest(req('/'))).status).toBe(429);
  fetcher.mockRejectedValueOnce(new Error('offline'));
  expect((await publicRequest(req('/'))).status).toBe(503);
});

it('persists the actual cart, retains changed or failed checkouts and posts only a token', async () => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
  const cart = createCartStore({ kind: 'guest' });
  await cart.persist.rehydrate();
  for (const id of ['tea', 'coffee'])
    cart.getState().addItem({
      productId: id,
      productName: id,
      productSlug: id,
      storeId: id,
      storeName: id,
      storeSlug: id,
      price: { amount: '100', currency: 'CAD' },
    });
  const fresh = createCartStore({ kind: 'guest' });
  await fresh.persist.rehydrate();
  expect(fresh.getState().groupedByStore()).toHaveLength(2);
  fetcher.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(completeDemo(fresh, 'fixture')).rejects.toThrow();
  expect(fresh.getState().items).toHaveLength(2);
  fetcher.mockImplementationOnce(async () => {
    cart.getState().updateQuantity('tea', 2);
    return new Response(null, { status: 204 });
  });
  await expect(completeDemo(fresh, 'fixture')).rejects.toThrow('Cart changed');
  expect(fresh.getState().totalItems()).toBe(3);
  fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await completeDemo(fresh, 'fixture');
  expect(fresh.getState().items).toHaveLength(0);
  for (const [url, options] of fetcher.mock.calls) {
    expect(url).toBe('/demo/complete');
    expect(options.body).toBe('fixture');
  }
});
