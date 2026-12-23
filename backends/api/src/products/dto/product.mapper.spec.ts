import { it, expect } from 'vitest';
import { ProductAvailability, ProductModel } from '@ecomsaas/domain';
import {
  toCatalogProduct,
  toProductListResponse,
  toProductResponse,
  toProductSummary,
} from './product.mapper';

it.each([
  [true, 0, ProductAvailability.Available, 'OUT_OF_STOCK'],
  [true, 1, ProductAvailability.Available, 'AVAILABLE'],
  [false, 0, ProductAvailability.Available, 'AVAILABLE'],
  [true, 5, ProductAvailability.PreOrder, 'PRE_ORDER'],
  [true, 5, ProductAvailability.Discontinued, 'DISCONTINUED'],
  [true, 0, ProductAvailability.ComingSoon, 'COMING_SOON'],
])(
  'keeps detail, store and search in sync with checkout for %s %s %s',
  (trackQuantity, quantity, availability, expected) => {
    const model = ProductModel.create({
      id: 'p',
      storeId: 's',
      name: 'Test',
      slug: 'test',
      availability,
      price: { amount: 100n, currency: 'CAD' },
      inventory: { trackQuantity, quantity },
      metadata: { privateNote: 'not for buyers' },
      supplierId: 'internal',
      images: [
        {
          src: '/catalog/tea.webp',
          main: true,
          type: 'webp',
          directory: 'internal',
          metadata: { privateNote: 'private' },
        },
      ],
    });
    const detail = toCatalogProduct(model);
    expect(detail.availability).toBe(expected);
    expect(detail.availability === 'AVAILABLE').toBe(model.isAvailable());
    expect(toProductListResponse([model], 1).products).toEqual([detail]);
    expect(toProductSummary(model).availability).toBe(expected);
    expect(JSON.stringify(detail)).not.toMatch(
      /supplier|inventory|metadata|privateNote|internal|isLowStock/
    );
    expect(toProductResponse(model)).toMatchObject({
      availability,
      inventory: { trackQuantity, quantity },
    });
  }
);

it('filters malformed legacy image metadata and uses the same primary photo for search', () => {
  const privateValue = { privateNote: 'hidden' };
  const images = [
    null,
    { src: privateValue, main: true },
    { src: '/catalog/first.webp', alt: privateValue, main: privateValue },
    { src: '/catalog/main.webp', main: true },
  ];
  const model = ProductModel.create({
    id: 'p',
    storeId: 's',
    name: 'Test',
    slug: 'test',
    price: { amount: 10n, currency: 'CAD' },
    images: images as never,
  });
  expect(toProductSummary(model).mainImage).toBe('/catalog/main.webp');
  expect(toCatalogProduct(model).images).toEqual([
    { src: '/catalog/first.webp', main: false },
    { src: '/catalog/main.webp', main: true },
  ]);
  expect(model.images).toEqual(images);
});
