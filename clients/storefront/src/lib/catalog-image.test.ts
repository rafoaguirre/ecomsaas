import { afterEach, expect, it, vi } from 'vitest';
import { catalogImage, imageOrigins, productImage } from '@ecomsaas/api-client';

const cdn = 'https://images.example.test';
const other = 'https://assets.example.test:8443';
const bundled = '/catalog/atlantic-roasters.webp';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('keeps bundled artwork available and denies remote sources by default', () => {
  vi.stubEnv('STOREFRONT_IMAGE_ORIGINS', undefined);
  expect(imageOrigins()).toEqual([]);
  expect(catalogImage(bundled)).toEqual({ src: bundled });
  expect(catalogImage(cdn + '/image.webp')).toBeUndefined();
});

it('accepts only exact HTTPS origins, changes at runtime and never proxies approved images', () => {
  vi.stubEnv('STOREFRONT_IMAGE_ORIGINS', [cdn, other, cdn].join(', '));
  expect(imageOrigins()).toEqual([cdn, other]);
  for (const origin of [cdn, other]) {
    const src = origin + '/public/photo.jpg?size=400';
    expect(catalogImage(src)).toEqual({ src, unoptimized: true, referrerPolicy: 'no-referrer' });
  }
  vi.stubEnv('STOREFRONT_IMAGE_ORIGINS', other);
  expect(catalogImage(cdn + '/image.png')).toBeUndefined();
  expect(catalogImage(other + '/image.png')?.src).toBe(other + '/image.png');
});

it.each([
  '*',
  'https://*.example.test',
  'https://user:fixture@images.example.test',
  'https://localhost',
  'https://127.0.0.1',
  'https://[::1]',
  'https://images.internal',
  'http://images.example.test',
  'https://assets.example.test:0',
  cdn + '/folder',
  cdn + '?key=fixture',
  cdn + '#fragment',
  cdn + '; script-src *',
  cdn + '\r\nX-Other: fixture',
  'a'.repeat(2049),
])('disables external images for an invalid allowlist entry (#%#)', (entry) => {
  vi.stubEnv('STOREFRONT_IMAGE_ORIGINS', cdn + ',' + entry);
  expect(imageOrigins()).toEqual([]);
  expect(catalogImage(cdn + '/photo.jpg')).toBeUndefined();
  expect(catalogImage(bundled)?.src).toBe(bundled);
});

it('rejects untrusted sources in product data and rehydrated carts', () => {
  vi.stubEnv('STOREFRONT_IMAGE_ORIGINS', cdn);
  for (const src of [
    null,
    {},
    'not a URL',
    '//images.example.test/image.jpg',
    'http://images.example.test/image.jpg',
    'https://images.example.test.other.test/image.jpg',
    'https://nested.images.example.test/image.jpg',
    'https://images.example.test:8443/image.jpg',
    'https://images.example.test@other.test/image.jpg',
    'https://user@images.example.test/image.jpg',
    'https://other.test\\@images.example.test/image.jpg',
    'data:image/png;base64,fixture',
    'javascript:void(0)',
    '/catalog/../login',
    '/catalog/%2e%2e/login',
    '/catalog/demo.svg',
    '/catalog/demo.webp?key=fixture',
    '/_next/image?url=fixture',
    '/api/v1/orders/fixture',
  ])
    expect(catalogImage(src)).toBeUndefined();
});

it('checks persisted cart images against the current page settings in the browser', () => {
  vi.stubEnv('STOREFRONT_IMAGE_ORIGINS', cdn);
  const page = JSON.stringify({ IMAGE_ORIGINS: [other] });
  vi.stubGlobal('document', { getElementById: () => ({ textContent: page }) });
  expect(catalogImage(cdn + '/previous.jpg')).toBeUndefined();
  expect(catalogImage(other + '/current.jpg')?.unoptimized).toBe(true);
});

it('selects the primary uploaded image and exposes only safe presentation fields', () => {
  vi.stubEnv('STOREFRONT_IMAGE_ORIGINS', cdn);
  const src = cdn + '/products/store/photo.webp';
  const images = [
    { src: bundled, main: false },
    { src, main: true, alt: 'Red kettle', metadata: { private: true }, directory: 'private' },
  ];
  expect(productImage(images)).toEqual({
    src,
    alt: 'Red kettle',
    unoptimized: true,
    referrerPolicy: 'no-referrer',
  });
  expect(productImage([{ src: bundled, alt: 123 }])).toEqual({ src: bundled, alt: undefined });
  vi.stubEnv('STOREFRONT_IMAGE_ORIGINS', undefined);
  expect(productImage(images)).toBeUndefined();
});

it('leaves malformed, missing or untrusted product images to the placeholder', () => {
  vi.stubEnv('STOREFRONT_IMAGE_ORIGINS', cdn);
  for (const images of [
    null,
    [],
    [null],
    { src: bundled },
    [{ url: bundled }],
    [{ src: other + '/pic.webp' }],
  ])
    expect(productImage(images)).toBeUndefined();
});
