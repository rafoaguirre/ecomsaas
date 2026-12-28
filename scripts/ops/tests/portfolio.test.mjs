// Run after pnpm build. Exercise the real Next.js production routers against a loopback-only API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { install } from '../../../test/db/fixtures/install.mjs';
import { catalog as seed } from '../../../test/db/fixtures/demo-catalog.mjs';

const host = '127.0.0.1';
const demo = 'demo.example.test';
const shop = 'shop.example.test';
const vendor = 'vendor.example.test';
const apiKey = randomBytes(32).toString('hex');
const turnstile = '0x' + randomBytes(16).toString('hex');

async function guestCatalog() {
  const db = new PGlite();
  try {
    await install(db);
    const vendors = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of vendors) {
      await db.query(
        'insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values ($1,$2,now(),$3::jsonb)',
        [id, id + '@example.test', JSON.stringify({ role: 'Vendor' })]
      );
    }
    await db.exec(seed(vendors, 'apply-test-catalog'));
    await db.exec('set role service_role');
    return (await db.query('select public.portfolio_catalog_v1() as demo')).rows[0].demo;
  } finally {
    await db.close();
  }
}

// Feed real rendered HTML into the release checker. Replace its HTTP transport entirely.
function verifyRenderedCatalog(pages) {
  const check = spawnSync(
    'python3',
    [
      '-B',
      '-c',
      `
import json, sys
from collections import defaultdict
from unittest.mock import patch
sys.path.insert(0, 'scripts/ops')
import release_portainer as release
pages = json.load(sys.stdin)
env = defaultdict(lambda: 'private-fixture', PUBLIC_STOREFRONT_ORIGIN='https://demo.example.test')
def offline(origin, path, *, raw=False, denied=False):
    return True if denied else pages[path].encode()
with patch.object(release, 'request', offline):
    assert release.verify_demo(env)
`,
    ],
    { input: JSON.stringify(pages), encoding: 'utf8' }
  );
  assert.equal(check.status, 0, check.stderr);
}

async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

function probe(port, hostname, path, method = 'GET', extra = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host,
        port,
        path,
        method,
        agent: false,
        headers: { host: hostname, 'cf-connecting-ip': '192.0.2.1', ...extra },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      }
    );
    req.once('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('Fixture timeout')));
    req.end();
  });
}
async function start(t, client, api, privateAlias) {
  const reservation = createServer();
  const port = await listen(reservation);
  await new Promise((done) => reservation.close(done));
  const child = spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '-H', host, '-p', String(port)],
    {
      cwd: new URL('../../../clients/' + client + '/', import.meta.url),
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        NEXT_TELEMETRY_DISABLED: '1',
        WEB_RUNTIME: 'test',
        ...(privateAlias
          ? { WEB_PRIVATE_ORIGIN: 'https://' + privateAlias }
          : { STOREFRONT_MODE: 'portfolio', PUBLIC_STOREFRONT_ORIGIN: 'https://' + demo }),
        WEB_SITE_URL: 'https://' + (client === 'vendor' ? vendor : shop),
        WEB_VENDOR_URL: 'https://' + vendor,
        WEB_STOREFRONT_URL: 'https://' + shop,
        CF_ACCESS_TEAM_URL: 'https://fixture.cloudflareaccess.com',
        WEB_ACCESS_AUD: 'a'.repeat(64),
        WEB_SUPABASE_URL: 'https://database.example.test',
        WEB_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
        WEB_STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture',
        TURNSTILE_SITE_KEY: '0x' + 'p'.repeat(22),
        TURNSTILE_SECRET_KEY: turnstile,
        PORTFOLIO_INTERNAL_KEY: apiKey,
        INTERNAL_API_URL: api,
      },
    }
  );
  child.stderr.resume();
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, 'exit');
    }
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) break;
    try {
      await probe(port, 'unknown.example.test', '/');
      return port;
    } catch {
      await delay(100);
    }
  }
  throw new Error('Build both clients before the portfolio integration test');
}

test('private clients protect login and auth redirects on canonical and approved alias hosts', async (t) => {
  const buyer = 'private.example.test:4101';
  const seller = 'private.example.test:4102';
  for (const [client, canonical, alias, other] of [
    ['storefront', shop, buyer, seller],
    ['vendor', vendor, seller, buyer],
  ]) {
    const port = await start(t, client, 'http://127.0.0.1:1', alias);
    for (const hostname of [canonical, alias]) {
      const login = await probe(port, hostname, '/login');
      assert.equal(login.status, 200);
      assert.match(login.text, /name="email"/);
      assert.ok(!login.text.includes('private.example.test'));
      const images =
        client === 'vendor' ? "img-src 'self' blob: https://" + shop : "img-src 'self'";
      assert.equal(login.headers['content-security-policy'], images);
      for (const setting of [apiKey, turnstile, 'http://127.0.0.1:1']) {
        assert.ok(!login.text.includes(setting), 'Private server setting in login page');
      }

      // No code is exchanged. The provider error must never follow the redirect.
      const marker = randomUUID();
      const callback = await probe(port, hostname, '/auth/callback?error=' + marker);
      assert.equal(callback.status, 303);
      assert.equal(callback.headers['referrer-policy'], 'no-referrer');
      assert.match(callback.headers['cache-control'], /\bprivate\b/);
      assert.match(callback.headers['cache-control'], /\bno-store\b/);
      assert.equal(new URL(callback.headers.location).origin, 'https://' + canonical);
      assert.ok(!callback.headers.location.includes(marker));
    }
    for (const hostname of [demo, other, 'private.example.test']) {
      const login = await probe(port, hostname, '/login', 'GET', { 'x-forwarded-host': alias });
      assert.equal(login.status, 403);
    }
  }
});

test('production storefront shares guest pages, keeps auth and commerce private, and denies vendor traffic', async (t) => {
  const catalog = await guestCatalog();
  const calls = [];
  let limited = false;
  const api = createServer((req, res) => {
    calls.push(req.url);
    if (
      req.headers['x-portfolio-key'] !== apiKey ||
      req.headers.cookie ||
      req.headers.authorization
    )
      res.writeHead(403).end();
    else if (req.url === '/internal/portfolio/limit') res.writeHead(limited ? 429 : 204).end();
    else if (req.url === '/internal/portfolio/catalog')
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(catalog));
    else res.writeHead(404).end();
  });
  const origin = 'http://' + host + ':' + (await listen(api));
  t.after(() => api.close());
  const port = await start(t, 'storefront', origin);
  const page = await probe(port, demo, '/', 'GET', {
    cookie: 'fixture=ignore',
    authorization: 'Bearer fixture',
  });
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('data-portfolio="demo"') && page.text.includes('Atlantic Roasters'));
  assert.ok(!page.headers['set-cookie']);
  assert.match(page.headers['content-security-policy'], /nonce-/);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal(page.headers['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.match(page.headers['cache-control'], /no-store/);
  for (const value of [
    shop,
    vendor,
    turnstile,
    apiKey,
    'sb_publishable_fixture',
    'pk_test_fixture',
    'database.example.test',
    '/register',
    '/login',
    origin,
  ]) {
    assert.equal(page.text.includes(value), false, 'Private setting or link in demo');
  }
  const pages = { '/': page.text };
  for (const store of catalog.stores) {
    const path = '/stores/' + store.slug;
    const response = await probe(port, demo, path);
    assert.equal(response.status, 200);
    pages[path] = response.text;
  }
  verifyRenderedCatalog(pages);
  const img = await probe(port, demo, '/_next/image?url=%2Fcatalog%2Ftidal.webp&w=640&q=75');
  assert.equal(img.status, 200, img.text.slice(0, 125));
  assert.match(img.headers['content-type'], /^image\//);
  const details = await probe(port, demo, '/stores/atlantic-roasters/products/tidal');
  assert.ok(details.text.includes('Tidal House Blend'));
  const item = catalog.products.find((p) => p.id === 'tidal');
  item.availability = 'OUT_OF_STOCK';
  const soldOut = await probe(port, demo, '/stores/atlantic-roasters/products/tidal');
  assert.match(soldOut.text, /Out of Stock/);
  assert.match((await probe(port, demo, '/stores/atlantic-roasters')).text, /Out of Stock/);
  item.availability = 'AVAILABLE';
  const restocked = await probe(port, demo, '/stores/atlantic-roasters/products/tidal');
  assert.match(restocked.text, /In Stock/);
  assert.doesNotMatch(restocked.text, /Out of Stock/);
  assert.ok(
    !(await probe(port, demo, '/stores/wrong/products/tidal')).text.includes('Tidal House Blend')
  );
  assert.ok(!(await probe(port, demo, '/stores?q=missing')).text.includes('Atlantic Roasters'));
  assert.equal((await probe(port, demo, '/checkout')).status, 200);
  assert.equal((await probe(port, shop, '/login')).status, 403);
  assert.equal((await probe(port, vendor, '/')).status, 403);
  for (const path of [
    '/login',
    '/register',
    '/forgot-password',
    '/auth/callback',
    '/auth/confirm',
    '/orders',
    '/checkout/confirmation',
    '/api/v1/orders/sample',
    '/dashboard',
  ]) {
    assert.equal((await probe(port, demo, path)).status, 404, path);
  }
  assert.equal((await probe(port, demo, '/', 'POST', { 'next-action': 'fixture' })).status, 404);
  assert.equal((await probe(port, demo, '/api/v1/stores/shop/checkout', 'POST')).status, 404);
  for (const operation of ['cancel', 'recover']) {
    const path = '/api/v1/stores/shop/checkout/order/' + operation;
    assert.equal((await probe(port, demo, path, 'POST')).status, 404, path);
  }
  assert.equal((await probe(port, demo, '/demo/complete', 'POST')).status, 403);
  limited = true;
  assert.equal((await probe(port, demo, '/stores')).status, 429);
  assert.deepEqual(
    new Set(calls),
    new Set(['/internal/portfolio/limit', '/internal/portfolio/catalog'])
  );
  const admin = await start(t, 'vendor', origin);
  for (const name of [demo, shop, vendor]) {
    assert.equal((await probe(admin, name, '/dashboard')).status, 403);
    assert.equal((await probe(admin, name, '/login')).status, 403);
  }
});
