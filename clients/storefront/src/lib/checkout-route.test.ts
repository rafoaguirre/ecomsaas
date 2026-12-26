import { afterEach, expect, it, vi } from 'vitest';
import { GET, POST } from '../app/api/v1/[...path]/route';

const host = 'https://shop.example.test/api/v1/';
const auth = 'Bearer fixture-token';
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([
  ['GET', 'orders/fixture'],
  ['GET', 'stores/shop/checkout/attempt'],
  ['POST', 'stores/shop/checkout'],
  ['POST', 'stores/shop/checkout/order/resume'],
  ['POST', 'stores/shop/checkout/order/recover'],
])('forwards only buyer credentials and JSON for %s %s', async (method, path) => {
  vi.stubEnv('INTERNAL_API_URL', 'http://api:3000');
  const requestId = crypto.randomUUID();
  const fetcher = vi
    .fn()
    .mockResolvedValue(
      Response.json(
        { ok: true },
        { status: 201, headers: { 'set-cookie': 'private', 'x-request-id': requestId } }
      )
    );
  vi.stubGlobal('fetch', fetcher);
  const route = method === 'GET' ? GET : POST;
  const res = await route(
    new Request(host + path, {
      method,
      headers: {
        authorization: auth,
        cookie: 'private',
        'x-request-id': crypto.randomUUID(),
        'cf-access-client-secret': 'private',
        'content-type': 'application/json',
      },
      body: method === 'POST' ? '{}' : null,
    })
  );
  expect(res.status).toBe(201);
  expect(res.headers.get('x-request-id')).toBe(requestId);
  expect(res.headers.get('set-cookie')).toBeNull();
  expect(res.headers.get('cache-control')).toContain('no-store');
  const call = fetcher.mock.calls[0];
  if (!call) throw new Error('Expected the private route to call the API');
  const [url, opts] = call;
  expect(url).toBe('http://api:3000/api/v1/' + path);
  expect(opts.headers).toEqual({ authorization: auth, 'content-type': 'application/json' });
  expect(opts.redirect).toBe('error');
  if (method === 'POST') expect(await new Response(opts.body).text()).toBe('{}');
});

it('drops invalid upstream request IDs even on a failed lookup', async () => {
  vi.stubEnv('INTERNAL_API_URL', 'http://api:3000');
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        Response.json({}, { status: 500, headers: { 'x-request-id': 'private-fixture' } })
      )
  );
  const res = await GET(new Request(host + 'orders/fixture', { headers: { authorization: auth } }));
  expect(res.status).toBe(500);
  expect(res.headers.get('x-request-id')).toBeNull();
});

it('refuses webhook, admin, arbitrary and unauthenticated paths locally', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  for (const path of [
    'webhooks/stripe',
    'orders/abc?next=elsewhere',
    'orders/a%2Fb',
    'stores/shop/checkout/abc/admin',
    'internal/jobs',
    'orders/abc/status',
  ]) {
    expect(
      (await POST(new Request(host + path, { method: 'POST', headers: { authorization: auth } })))
        .status
    ).toBe(404);
  }
  expect((await GET(new Request(host + 'orders/id'))).status).toBe(401);
  expect(fetcher).not.toHaveBeenCalled();
});
