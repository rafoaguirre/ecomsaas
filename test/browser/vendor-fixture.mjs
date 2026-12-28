import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { buffer, json } from 'node:stream/consumers';
import { openWeb } from './web-fixture.mjs';

export async function openEditor(
  t,
  { inventory, create = false, conflict = false, uploads = false, photo, images = [] } = {}
) {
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
    images,
    updated_at: 'initial',
  };
  const attempts = [];
  const files = [];
  const cdn = 'https://images.example.test';
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    function reply(status, body) {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    }
    if (path === '/api/v1/products/images/config')
      return reply(200, { origin: uploads ? cdn : null });
    if (path === '/auth/v1/user') return reply(200, user);
    if (path === '/rest/v1/vendor_profiles') return reply(200, [{ id: user.id }]);
    if (path === '/rest/v1/stores') return reply(200, [store]);
    if (path === '/rest/v1/products') return reply(200, [product]);
    if (
      (create && req.method === 'POST' && path === '/api/v1/products') ||
      (!create && req.method === 'PUT' && path === '/api/v1/products/' + product.id)
    ) {
      let body;
      const multipart = req.headers['content-type']?.startsWith('multipart/form-data');
      if (multipart) {
        const form = await new Response(await buffer(req), { headers: req.headers }).formData();
        body = JSON.parse(form.get('product'));
        files.push(form.get('image'));
      } else {
        body = await json(req);
      }
      attempts.push(body);
      if (conflict) {
        product.inventory = { ...inventory, quantity: 3 };
        product.updated_at = 'reserved';
        return reply(409, {});
      }
      if (attempts.length === 1) return reply(400, {});
      Object.assign(product, {
        name: body.name ?? product.name,
        images: body.removeImage
          ? []
          : multipart
            ? [{ src: cdn + '/products/photo.webp', main: true }]
            : product.images,
        price_amount: Number(body.price?.amount ?? product.price_amount),
        price_currency: body.price?.currency ?? product.price_currency,
        inventory: body.inventory ? { ...product.inventory, ...body.inventory } : product.inventory,
        updated_at: 'saved-' + attempts.length,
      });
      return reply(create ? 201 : 200, product);
    }
    reply(404, {});
  });
  const { origin, page } = await openWeb(t, 'vendor', server, {
    STOREFRONT_IMAGE_ORIGINS: cdn,
  });
  if (photo)
    await page.route(cdn + '/**', (route) =>
      route.fulfill({ body: photo, contentType: 'image/webp' })
    );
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
  const dashboard = await page.goto(origin + '/dashboard/products');
  assert.match(dashboard.headers()['cache-control'], /\bno-store\b/);
  assert.equal(dashboard.headers()['content-security-policy'], "img-src 'self' blob: " + cdn);
  await page.getByRole('link', { name: create ? 'Add product' : 'Edit', exact: true }).click();
  const save = page.getByRole('button', { name: create ? 'Create product' : 'Save changes' });
  await save.waitFor();
  return { page, save, attempts, files };
}
