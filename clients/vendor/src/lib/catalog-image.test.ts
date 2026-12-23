import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { thumbnailSource, vendorImagePolicy } from './catalog-image';

const shop = 'https://shop.example.test';
const cdn = 'https://images.example.test';
const bundled = '/catalog/atlantic-roasters.webp';
const uploaded = cdn + '/products/store/photo.webp';

beforeEach(() => {
  vi.stubEnv('WEB_RUNTIME', 'test');
  vi.stubEnv('WEB_STOREFRONT_URL', shop);
  vi.stubEnv('STOREFRONT_IMAGE_ORIGINS', cdn);
});
afterEach(() => vi.unstubAllEnvs());

it('resolves bundled images on the storefront and uploaded images on the allowed host', () => {
  expect(thumbnailSource([{ src: bundled }])).toBe(shop + bundled);
  expect(thumbnailSource([{ src: bundled }, { src: uploaded, main: true }])).toBe(uploaded);
  expect(vendorImagePolicy()).toBe("img-src 'self' blob: " + shop + ' ' + cdn);
});

it('previews the same primary entry as the catalog when old image flags are malformed', () => {
  const legacy = { src: bundled, main: 'false' };
  const selected = { src: uploaded, main: true };
  expect(thumbnailSource([legacy, selected])).toBe(uploaded);
  expect(thumbnailSource([null, { main: true }, legacy, selected])).toBe(uploaded);
  expect(thumbnailSource([null, legacy, { src: uploaded, main: 'true' }])).toBe(shop + bundled);
});

it('rejects unapproved vendor sources even when the browser can load previews or bundled images', () => {
  for (const src of [
    shop + '/arbitrary.png',
    'blob:' + shop + '/fixture',
    cdn + '.other.test/photo.webp',
    '/catalog/../login',
    '//images.example.test/photo.webp',
    'data:image/png,fixture',
  ])
    expect(thumbnailSource([{ src }])).toBeUndefined();
  vi.stubEnv('STOREFRONT_IMAGE_ORIGINS', cdn + ',*');
  expect(thumbnailSource([{ src: uploaded }])).toBeUndefined();
  expect(thumbnailSource([{ src: bundled }])).toBe(shop + bundled);
  expect(vendorImagePolicy()).toBe("img-src 'self' blob: " + shop);
});

it.each(['https://*', 'https://*.example.test', shop + ';style-src', shop + ',other', 'malformed'])(
  'keeps invalid storefront origins out of thumbnail URLs and CSP (#%#)',
  (origin) => {
    vi.stubEnv('WEB_STOREFRONT_URL', origin);
    expect(thumbnailSource([{ src: bundled }])).toBeUndefined();
    expect(vendorImagePolicy()).toBe("img-src 'self' blob: " + cdn);
  }
);
