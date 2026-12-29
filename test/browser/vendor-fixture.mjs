import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { buffer, json } from 'node:stream/consumers';
import { openAccount } from './web-fixture.mjs';

export async function openEditor(
  t,
  { inventory, create = false, conflict = false, uploads = false, photo, images = [] } = {}
) {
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
  async function handle(req, { pathname: path }, send) {
    if (path === '/api/v1/products/images/config') return send({ origin: uploads ? cdn : null });
    if (path === '/rest/v1/products') return send([product]);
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
        return send({}, 409);
      }
      if (attempts.length === 1) return send({}, 400);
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
      return send(product, create ? 201 : 200);
    }
    send({}, 404);
  }
  const { origin, page } = await openAccount(t, 'vendor', handle, {
    store,
    env: { STOREFRONT_IMAGE_ORIGINS: cdn },
  });
  if (photo)
    await page.route(cdn + '/**', (route) =>
      route.fulfill({ body: photo, contentType: 'image/webp' })
    );
  // Client navigation exercises the native select defaults that differ on a hard reload.
  const dashboard = await page.goto(origin + '/dashboard/products');
  assert.match(dashboard.headers()['cache-control'], /\bno-store\b/);
  assert.equal(dashboard.headers()['content-security-policy'], "img-src 'self' blob: " + cdn);
  await page.getByRole('link', { name: create ? 'Add product' : 'Edit', exact: true }).click();
  const save = page.getByRole('button', { name: create ? 'Create product' : 'Save changes' });
  await save.waitFor();
  return { page, save, attempts, files };
}
