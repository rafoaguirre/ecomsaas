import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { json } from 'node:stream/consumers';
import { chromium } from 'playwright-core';

// Run the built dashboard and real server actions. Only Auth, catalog reads and
// API responses are simulated. Both listeners get fresh loopback ports per test.
function startVendor(api) {
  return spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '0'],
    {
      cwd: new URL('../../clients/vendor/', import.meta.url),
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        NEXT_TELEMETRY_DISABLED: '1',
        WEB_SUPABASE_URL: api,
        WEB_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
        INTERNAL_API_URL: api,
        STOREFRONT_MODE: 'private',
      },
    }
  );
}

async function vendorOrigin(child) {
  for await (const line of createInterface({ input: child.stdout })) {
    const address = line.match(/http:\/\/127\.0\.0\.1:\d+/);
    if (address) return address[0];
  }
  throw new Error('Vendor server did not start. Run pnpm build first.');
}

export async function openEditor(t, { inventory, create = false, conflict = false } = {}) {
  const user = { id: randomUUID(), email: 'vendor@example.test', app_metadata: { role: 'Vendor' } };
  const store = { id: randomUUID(), name: 'Sample shop', slug: 'sample-shop' };
  const product = {
    id: randomUUID(),
    store_id: store.id,
    name: 'Tea',
    slug: 'tea',
    tags: [],
    description: null,
    is_active: true,
    availability: 'AVAILABLE',
    price_amount: 250,
    price_currency: 'CAD',
    inventory: inventory ?? null,
    updated_at: 'initial',
  };
  const attempts = [];
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    function reply(status, body) {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    }
    if (path === '/auth/v1/user') return reply(200, user);
    if (path === '/rest/v1/vendor_profiles') return reply(200, [{ id: user.id }]);
    if (path === '/rest/v1/stores') return reply(200, [store]);
    if (path === '/rest/v1/products') return reply(200, [product]);
    if (
      (create && req.method === 'POST' && path === '/api/v1/products') ||
      (!create && req.method === 'PUT' && path === '/api/v1/products/' + product.id)
    ) {
      const body = await json(req);
      attempts.push(body);
      if (conflict) {
        product.inventory = { ...inventory, quantity: 3 };
        product.updated_at = 'reserved';
        return reply(409, {});
      }
      if (attempts.length === 1) return reply(400, {});
      Object.assign(product, {
        name: body.name,
        price_amount: Number(body.price?.amount ?? product.price_amount),
        price_currency: body.price?.currency ?? product.price_currency,
        inventory: { ...product.inventory, ...body.inventory },
        updated_at: 'saved',
      });
      return reply(create ? 201 : 200, product);
    }
    reply(404, {});
  });
  // Stop the browser and drain Next before retiring the API used by prefetches.
  let child;
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      if (child?.kill()) await once(child, 'exit');
      server.close();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  child = startVendor('http://127.0.0.1:' + server.address().port);
  const origin = await vendorOrigin(child);
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const session = {
    user,
    access_token: 'fixture',
    refresh_token: 'fixture',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  };
  await page.context().addCookies([
    {
      name: 'ecom-vendor-session',
      value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'),
      url: origin,
    },
  ]);
  // Client navigation exercises the native select defaults that differ on a hard reload.
  await page.goto(origin + '/dashboard/products');
  await page.getByRole('link', { name: create ? 'Add product' : 'Edit', exact: true }).click();
  const save = page.getByRole('button', { name: create ? 'Create product' : 'Save changes' });
  await save.waitFor();
  return { page, save, attempts };
}
