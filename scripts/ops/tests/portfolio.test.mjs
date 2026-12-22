import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { buildPortfolio } from '../build-portfolio.mjs';
import { createHandler } from '../../../clients/portfolio/worker.mjs';
import { readCart, summarize } from '../../../clients/portfolio/public/cart.js';

const origin = 'https://preview.example.test';
const challenge = { success: true, hostname: 'preview.example.test', action: 'portfolio_checkout' };
const script = new URL('../../../clients/portfolio/', import.meta.url);
const client = 'sample-visitor';

// Offline by default, including unexpected calls on rejection paths.
function handle(
  input,
  env,
  verify = () => {
    throw new Error('Unexpected verification');
  }
) {
  return createHandler([{ slug: 'sample', products: [{ slug: 'tidal' }] }], verify)(input, env);
}

function fixture() {
  const allowed = { limit: async ({ key }) => ({ success: key === client }) };
  return {
    PORTFOLIO_ORIGIN: origin,
    TURNSTILE_SITE_KEY: '0x' + 'a'.repeat(22),
    TURNSTILE_SECRET_KEY: '0x' + 'b'.repeat(32),
    BROWSE_LIMIT: allowed,
    CHECKOUT_LIMIT: allowed,
    ASSETS: { fetch: async () => new Response('sample') },
  };
}

function request(path = '/', init = {}) {
  return new Request(origin + path, {
    ...init,
    headers: { 'cf-connecting-ip': client, ...init.headers },
  });
}

function submit(body = 'challenge-value', headers = {}) {
  return request('/checkout', {
    method: 'POST',
    body,
    ...(typeof body === 'string' ? {} : { duplex: 'half' }),
    headers: { origin, 'content-type': 'text/plain', ...headers },
  });
}

test('build publishes only the deterministic, synthetic 3 × 6 catalog and reviewed assets', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'portfolio-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await buildPortfolio(dir);
  assert.deepEqual((await readdir(dir)).sort(), [
    'app.js',
    'cart.js',
    'catalog',
    'catalog.json',
    'index.html',
    'style.css',
  ]);
  const json = await readFile(join(dir, 'catalog.json'), 'utf8');
  const stores = JSON.parse(json);
  assert.deepEqual(
    stores.map((s) => s.slug),
    ['atlantic-roasters', 'northline-living', 'harbour-and-field']
  );
  const images = [];
  for (const store of stores) {
    assert.deepEqual(Object.keys(store).sort(), [
      'city',
      'description',
      'name',
      'products',
      'province',
      'slug',
    ]);
    assert.equal(store.products.length, 6);
    images.push(store.slug + '.webp');
    for (const product of store.products) {
      assert.deepEqual(Object.keys(product).sort(), [
        'cents',
        'description',
        'name',
        'slug',
        'tag',
      ]);
      assert.ok(
        product.tag && product.name && Number.isInteger(product.cents) && product.cents > 0
      );
      images.push(product.slug + '.webp');
    }
  }
  assert.deepEqual((await readdir(join(dir, 'catalog'))).sort(), images.sort());
  const publicHandler = createHandler(stores);
  for (const name of images) {
    const result = await publicHandler(request('/catalog/' + name), fixture());
    assert.equal(result.headers.get('content-type'), 'image/webp');
    const image = await readFile(join(dir, 'catalog', name));
    assert.equal(image.toString('ascii', 8, 12), 'WEBP');
  }
  for (const name of ['app.js', 'cart.js', 'catalog.json', 'index.html', 'style.css']) {
    const text = await readFile(join(dir, name), 'utf8');
    assert.doesNotMatch(
      text,
      /@example|[a-f0-9]{8}-[a-f0-9]{4}-|supabase|stripe|\/api\/|secret_key|\.innerHTML/i
    );
    const destinations = text.match(/https?:\/\/[^'"]+/g) ?? [];
    for (const destination of destinations)
      assert.equal(new URL(destination).origin, 'https://challenges.cloudflare.com');
  }
  await buildPortfolio(dir);
  assert.equal(await readFile(join(dir, 'catalog.json'), 'utf8'), json);
  const extra = join(dir, '.dev.vars');
  await writeFile(extra, 'unexpected');
  await assert.rejects(buildPortfolio(dir), /Unexpected file/);
  await unlink(extra);
  const path = join(dir, 'catalog', images[0]);
  await unlink(path);
  await symlink(join(dir, 'index.html'), path);
  await assert.rejects(buildPortfolio(dir), /Unexpected file/);
});

test('deployment template has no route, fallback host, credentials or private bindings', async () => {
  const config = JSON.parse(await readFile(new URL('wrangler.jsonc', script), 'utf8'));
  assert.deepEqual(Object.keys(config).sort(), [
    'assets',
    'build',
    'compatibility_date',
    'keep_vars',
    'main',
    'name',
    'preview_urls',
    'ratelimits',
    'workers_dev',
  ]);
  assert.deepEqual(config.build, { command: 'pnpm -w exec node scripts/ops/build-portfolio.mjs' });
  assert.equal(config.main, 'entry.mjs');
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.assets, {
    directory: './dist',
    binding: 'ASSETS',
    run_worker_first: true,
    not_found_handling: 'none',
  });
  assert.deepEqual(
    config.ratelimits.map(({ name, simple }) => [name, simple.limit, simple.period]),
    [
      ['BROWSE_LIMIT', 180, 60],
      ['CHECKOUT_LIMIT', 5, 60],
    ]
  );
  assert.equal(new Set(config.ratelimits.map(({ namespace_id }) => namespace_id)).size, 2);
});

test('only allowlisted GET and HEAD assets pass with restrictive response headers', async () => {
  const env = fixture();
  const calls = [];
  env.ASSETS.fetch = async (asset) => {
    calls.push({
      method: asset.method,
      cookies: asset.headers.get('cookie'),
      auth: asset.headers.get('authorization'),
    });
    return new Response('public', { headers: { 'Set-Cookie': 'unsafe', 'X-Backend': 'internal' } });
  };
  for (const path of [
    '/',
    '/app.js',
    '/cart.js',
    '/style.css',
    '/catalog.json',
    '/catalog/tidal.webp',
  ]) {
    const response = await handle(
      request(path, { headers: { cookie: 'ignored', authorization: 'ignored' } }),
      env
    );
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'public');
    assert.equal(response.headers.has('set-cookie'), false);
    assert.equal(response.headers.has('x-backend'), false);
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  }
  assert.equal(await (await handle(request('/', { method: 'HEAD' }), env)).text(), '');
  for (const path of [
    '/api/v1/stores',
    '/auth/callback',
    '/vendor',
    '/checkout',
    '/catalog/not.webp.txt',
    '/catalog/unlisted.webp',
    '/catalog/%2e%2e/.dev.vars',
    '/worker.mjs',
    '/index.html',
    '/?redirect=other',
    '/settings.json?debug',
  ]) {
    assert.equal((await handle(request(path), env)).status, 404);
  }
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS'])
    assert.equal((await handle(request('/', { method }), env)).status, 405);
  assert.equal(calls.length, 7);
  assert.ok(calls.every(({ auth, cookies }) => !auth && !cookies));
  env.ASSETS.fetch = async () => Response.redirect('https://elsewhere.example.test');
  assert.equal((await handle(request(), env)).status, 404);
});

test('wrong origins, missing controls, swapped keys and test keys fail closed', async () => {
  const env = fixture();
  const config = await handle(request('/settings.json'), env);
  assert.deepEqual(await config.json(), { siteKey: env.TURNSTILE_SITE_KEY });
  assert.equal(config.headers.get('cache-control'), 'no-store');
  const extended = { ...env, TURNSTILE_SITE_KEY: env.TURNSTILE_SITE_KEY + 'a' };
  assert.equal((await handle(request('/settings.json'), extended)).status, 200);
  for (const url of [
    origin.replace('https', 'http'),
    origin + ':9443',
    origin + '.elsewhere.test',
  ]) {
    assert.equal((await handle(new Request(url), env)).status, 403);
  }
  assert.equal((await handle(new Request(origin), env)).status, 503);
  for (const name of Object.keys(env)) {
    const missing = { ...env, [name]: undefined };
    for (const target of [request('/settings.json'), request(), submit()]) {
      const result = await handle(target, missing);
      assert.ok([403, 503].includes(result.status));
      assert.equal(await result.text(), '');
    }
  }
  for (const change of [
    { TURNSTILE_SITE_KEY: env.TURNSTILE_SECRET_KEY, TURNSTILE_SECRET_KEY: env.TURNSTILE_SITE_KEY },
    { TURNSTILE_SITE_KEY: '1x' + '0'.repeat(22) },
    { TURNSTILE_SECRET_KEY: '1x' + '0'.repeat(32) },
  ])
    assert.equal((await handle(request('/settings.json'), { ...env, ...change })).status, 503);
});

test('rate denial, failed bindings and invalid requests never contact verification', async () => {
  const deny = { limit: async () => ({ success: false }) };
  const down = {
    limit: async () => {
      throw new Error('private provider details');
    },
  };
  const env = fixture();
  let calls = 0;
  const verify = () => {
    calls++;
  };
  for (const [input, change, status] of [
    [request(), { BROWSE_LIMIT: deny }, 429],
    [submit(), { BROWSE_LIMIT: deny }, 429],
    [submit(), { CHECKOUT_LIMIT: deny }, 429],
    [submit(), { CHECKOUT_LIMIT: down }, 503],
    [submit(), { BROWSE_LIMIT: down }, 503],
    [submit('value', { origin: 'null' }), {}, 403],
    [submit('value', { origin: origin + '.other.test' }), {}, 403],
    [submit('value', { 'content-type': 'application/json' }), {}, 415],
    [submit(''), {}, 400],
    [submit('one\ntwo'), {}, 400],
    [submit('x'.repeat(2049)), {}, 400],
    [
      submit(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(2048).fill(65));
            c.enqueue(Uint8Array.of(65));
            c.close();
          },
        })
      ),
      {},
      400,
    ],
  ]) {
    const result = await handle(input, { ...env, ...change }, verify);
    assert.equal(result.status, status);
    if (status === 429) assert.equal(result.headers.get('retry-after'), '60');
    assert.equal(await result.text(), '');
  }
  assert.equal(calls, 0);
});

test('only one verified action for the exact hostname can complete each simulation', async () => {
  const env = fixture();
  const calls = [];
  const verify = async (url, options) => {
    calls.push({ url, options });
    return Response.json(calls.length === 1 ? challenge : { success: false });
  };
  const result = await handle(submit(), env, verify);
  assert.equal(result.status, 204);
  assert.equal(await result.text(), '');
  assert.equal((await handle(submit(), env, verify)).status, 403);
  assert.equal(calls.length, 2);
  const { url, options } = calls[0];
  assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(Object.fromEntries(options.body), {
    secret: env.TURNSTILE_SECRET_KEY,
    response: 'challenge-value',
  });
  for (const invalid of [
    { hostname: 'other.example.test' },
    { action: 'login' },
    { success: 'true' },
    { success: false },
  ]) {
    const rejected = await handle(submit(), env, async () =>
      Response.json({ ...challenge, ...invalid })
    );
    assert.equal(rejected.status, 403);
  }
  for (const unavailable of [
    async () => Response.json(challenge, { status: 500 }),
    async () => new Response('malformed'),
    async () => {
      throw new Error(env.TURNSTILE_SECRET_KEY);
    },
  ]) {
    const failed = await handle(submit(), env, unavailable);
    assert.equal(failed.status, 503);
    assert.equal(await failed.text(), '');
  }
});

test('cart restores known quantities only and sums integer cents separately by shop', () => {
  const stores = [
    {
      products: [
        { slug: 'one', cents: 2250 },
        { slug: 'other', cents: 2200 },
      ],
    },
    { products: [{ slug: 'two', cents: 2600 }] },
  ];
  const products = stores.flatMap((store) => store.products);
  for (const serialized of [
    '{',
    'null',
    '{"one":1.5,"other":-1,"two":37,"unknown":2}',
    '{"one":"2","two":0,"__proto__":3}',
  ])
    assert.equal(readCart(products, serialized).size, 0);
  const cart = readCart(products, '{"one":2,"two":1,"price":0}');
  const { total, count, groups } = summarize(stores, cart);
  assert.equal(count, 3);
  assert.deepEqual(
    groups.map((g) => g.subtotal),
    [4500, 2600]
  );
  assert.equal(total, 7100);
});
