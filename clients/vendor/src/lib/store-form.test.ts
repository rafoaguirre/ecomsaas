import { it, expect } from 'vitest';
import { ApiError } from '@ecomsaas/api-client';
import { readStoreForm, storeFailure, slugify } from './store-form';
const valid = {
  name: ' Tea ',
  slug: 'tea-shop',
  street: ' Street ',
  city: 'Town',
  province: 'NS',
  country: 'CA',
  postalCode: 'B1A1A1',
};
function parse(
  values: Record<string, string>,
  mode: Parameters<typeof readStoreForm>[1] = 'create'
) {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return readStoreForm(data, mode);
}
it('trims the address and omits blank optional contacts', () => {
  const { fields, payload } = parse({ ...valid, email: ' ', phone: '' });
  expect(fields).toEqual({});
  expect(JSON.parse(JSON.stringify(payload))).toEqual({
    name: 'Tea',
    slug: valid.slug,
    storeType: 'GENERAL',
    address: {
      street: 'Street',
      city: 'Town',
      province: 'NS',
      country: 'CA',
      postalCode: 'B1A1A1',
    },
  });
});
it('validates the detail step independently and trims a truncated separator', () => {
  expect(parse({ name: 'Shop', slug: 'shop' }, 'details').fields).toEqual({});
  expect(slugify('A'.repeat(49) + ' store')).toBe('a'.repeat(49));
  for (const slug of ['a', 'a--b', 'Upper', 'a-', '-abc', 'x'.repeat(51)])
    expect(parse({ ...valid, slug }).fields.slug).toBeTruthy();
});
it('requires complete edits and accepts settings with no address change', () => {
  expect(parse({ name: 'Tea' }, 'settings').fields).toEqual({});
  expect(parse({ name: 'Tea', city: 'Town' }, 'settings').fields.street).toBeTruthy();
  const errors = parse({ ...valid, name: ' ', city: ' ', phone: '123', email: 'x@y' }).fields;
  expect(Object.keys(errors).sort()).toEqual(['city', 'email', 'name', 'phone']);
});
it('only sends explicit address visibility changes from settings', () => {
  const settings = (showFullAddress?: string) =>
    parse({ name: 'Tea', ...(showFullAddress ? { showFullAddress } : {}) }, 'settings').payload;
  expect(settings()).not.toHaveProperty('metadata');
  expect(settings('on')).not.toHaveProperty('metadata');
  expect(parse({ ...valid, showFullAddress: 'true' }).payload).not.toHaveProperty('metadata');
  for (const value of [true, false]) {
    const change = settings(String(value));
    expect(change).toMatchObject({ metadata: { showFullAddress: value } });
    expect(change).not.toHaveProperty('address');
  }
});
it('maps validation paths and slug conflicts without confusing other errors', () => {
  expect(
    storeFailure(
      new ApiError(400, 'Invalid', {
        fieldErrors: { 'address.city': 'Check city', phoneNumber: 'Check phone' },
      })
    ).fields
  ).toEqual({ city: 'Check city', phone: 'Check phone' });
  for (const error of [
    new ApiError(400, 'Store slug is already in use', { field: 'slug' }),
    new ApiError(409, 'Slug taken'),
  ])
    expect(storeFailure(error).fields?.slug).toMatch(/taken/);
  expect(storeFailure(new ApiError(409, 'other')).fields).toBeUndefined();
  expect(storeFailure(new ApiError(401, 'missing')).signIn).toBe(true);
  expect(storeFailure(new Error('internal')).error).toMatch(/Try again/);
});
