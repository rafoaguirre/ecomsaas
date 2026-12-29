import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { openWeb } from './web-fixture.mjs';

const cdn = 'https://images.example.test';
const source = cdn + '/products/sample/kettle.webp';
const missing = cdn + '/products/sample/missing.webp';

function catalogServer() {
  const shop = {
    id: 'sample',
    slug: 'sample',
    name: 'Sample',
    isActive: true,
    storeType: 'GENERAL',
  };
  const product = {
    id: 'kettle',
    slug: 'kettle',
    name: 'Kettle',
    storeId: shop.id,
    availability: 'AVAILABLE',
    tags: [],
    price: { amount: '500', currency: 'CAD' },
    images: [{ src: '/catalog/tidal.webp' }, { src: source, alt: 'Red kettle', main: true }],
  };
  const products = [
    product,
    { ...product, id: 'missing', name: 'Missing', images: [{ src: missing }] },
    {
      ...product,
      id: 'blocked',
      name: 'Blocked',
      images: [{ src: 'https://other.example.test/photo.webp' }],
    },
  ];
  const pages = new Map([
    ['/api/v1/stores/slug/sample', shop],
    ['/api/v1/stores/sample/products', { products, totalCount: products.length }],
    ['/api/v1/products/kettle', product],
  ]);
  return createServer((req, res) => {
    const result = pages.get(new URL(req.url, 'http://127.0.0.1').pathname);
    res.writeHead(result ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(result ?? {}));
  });
}

async function checkImage(locator) {
  await locator.waitFor();
  assert.equal(await locator.getAttribute('src'), source);
  assert.equal(await locator.getAttribute('referrerpolicy'), 'no-referrer');
  await locator.evaluate((image) => image.decode());
}

test('private storefront loads approved primary photos on cards, detail and restored cart', async (t) => {
  const { origin, page } = await openWeb(t, 'storefront', catalogServer(), {
    STOREFRONT_IMAGE_ORIGINS: cdn,
  });
  const photo = await readFile(
    new URL('../../clients/storefront/public/catalog/tidal.webp', import.meta.url)
  );
  const requests = [];
  await page.route('**/*', (route) => {
    const req = route.request();
    if (req.url().startsWith(origin + '/')) return route.continue();
    if (req.resourceType() === 'image') requests.push([req.url(), req.headers().referer]);
    if (req.url() === source) return route.fulfill({ body: photo, contentType: 'image/webp' });
    return route.fulfill({ status: 404 });
  });
  await page.goto(origin + '/stores/sample');
  await checkImage(page.getByAltText('Red kettle'));
  for (const name of ['Missing', 'Blocked']) {
    const card = page.getByRole('link', { name: new RegExp(name) });
    await card.locator('svg').waitFor();
    assert.equal(await card.locator('img').count(), 0);
  }
  assert.ok(requests.some(([url]) => url === missing));
  assert.ok(requests.some(([url]) => url === source));
  await page.getByAltText('Red kettle').click();
  await page.getByRole('heading', { name: 'Kettle', exact: true }).waitFor();
  await checkImage(page.getByAltText('Red kettle'));
  await page.getByRole('button', { name: 'Add to Cart' }).click();
  const cart = page.getByRole('button', { name: 'Shopping cart, 1 items' });
  await cart.waitFor();
  await page.reload();
  await cart.click();
  await checkImage(page.getByRole('dialog').getByAltText('Kettle'));
  assert.ok(requests.every(([url, referrer]) => [source, missing].includes(url) && !referrer));
});
