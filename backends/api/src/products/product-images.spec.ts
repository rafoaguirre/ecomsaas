import { createHash } from 'node:crypto';
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { ConcurrencyError, ValidationError } from '@ecomsaas/domain';
import { it, expect, vi } from 'vitest';
import sharp from 'sharp';
import { checkImageEdit, prepareProductImage, publicImageBase } from './product-images';

const cdn = 'https://images.example.test';
const gallery = [
  { src: '/catalog/other.webp', main: false, type: 'webp', directory: 'catalog' },
  { src: '/catalog/main.webp', main: true, type: 'webp', directory: 'catalog' },
];
const version = createHash('sha256').update(JSON.stringify(gallery)).digest('hex');
const file = async () => ({
  mimetype: 'image/png',
  buffer: await sharp({ create: { width: 2, height: 1, channels: 3, background: '#268b63' } })
    .png()
    .toBuffer(),
});
const storage = () => ({
  publicBase: cdn,
  objects: {
    put: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
  },
});

it('requires an exact approved public read base and a fully valid client allowlist', () => {
  expect(publicImageBase(cdn + '/assets/', ' https://static.example.test, ' + cdn)).toBe(
    cdn + '/assets'
  );
  for (const candidate of [
    undefined,
    cdn + '/?signature=test',
    cdn + '#',
    cdn + '/../a',
    cdn + '/a%20b',
    'https://user@images.example.test',
    'https://other.example.test',
    'https://127.0.0.1',
    'http://images.example.test',
  ]) {
    expect(publicImageBase(candidate, cdn)).toBeUndefined();
  }
  for (const entry of [
    undefined,
    '*',
    cdn + '/',
    cdn + ',bad',
    cdn + ',https://user@cdn.example.test',
    cdn + ',https://a.internal',
    cdn + ',https://127.0.0.1',
    Array(100).fill(cdn).join(','),
  ]) {
    expect(publicImageBase(cdn, entry)).toBeUndefined();
  }
});

it('guards replacement and removal with the original gallery snapshot', () => {
  for (const remove of [true, false]) {
    expect(() => checkImageEdit(gallery, undefined, remove, !remove)).toThrow(BadRequestException);
    expect(() => checkImageEdit([], version, remove, !remove)).toThrow(ConcurrencyError);
    expect(() => checkImageEdit(gallery, version, remove, !remove)).not.toThrow();
  }
  expect(() => checkImageEdit(gallery, version, true, true)).toThrow(BadRequestException);
  expect(() => checkImageEdit(gallery, version, false, false)).toThrow(BadRequestException);
});

it('replaces only the primary photo and keeps existing files and secondary entries intact', async () => {
  const bucket = storage();
  const staged = await prepareProductImage(bucket, gallery, await file());
  const key = bucket.objects.put.mock.calls[0]![0];
  expect(staged?.images).toEqual([
    { src: cdn + '/' + key, main: true, directory: 'products', type: 'image/webp' },
    gallery[0],
  ]);
  expect((await prepareProductImage(null, gallery, undefined, true))?.images).toEqual([gallery[0]]);
  expect(await prepareProductImage(null, gallery)).toBeUndefined();
  expect(gallery).toHaveLength(2);
  expect(bucket.objects.delete).not.toHaveBeenCalled();
});

it('targets only the previewed primary entry when editing a malformed legacy gallery', async () => {
  const legacy = { ...gallery[0], main: 'false' };
  const missing = { main: true };
  const images = [null, missing, legacy, gallery[1]] as unknown as typeof gallery;
  const remaining = [null, missing, legacy];
  expect((await prepareProductImage(null, images, undefined, true))?.images).toEqual(remaining);
  const replacement = await prepareProductImage(storage(), images, await file());
  expect(replacement?.images.slice(1)).toEqual(remaining);
  const fallback = [null, legacy, { ...gallery[1], main: 'true' }] as unknown as typeof gallery;
  expect((await prepareProductImage(null, fallback, undefined, true))?.images).toEqual([
    null,
    fallback[2],
  ]);
});

it('sanitizes provider failures and never deletes a preexisting image', async () => {
  const bucket = storage();
  bucket.objects.put.mockRejectedValueOnce(new Error('provider detail'));
  const save = prepareProductImage(bucket, gallery, await file());
  await expect(save).rejects.toBeInstanceOf(ServiceUnavailableException);
  await expect(save).rejects.not.toThrow(/provider detail/);
  expect(bucket.objects.delete).not.toHaveBeenCalled();
});

it.each([new ValidationError('invalid'), new ConcurrencyError('stale')])(
  'discards only a new object after definite rejection (%s)',
  async (error) => {
    const bucket = storage();
    const staged = await prepareProductImage(bucket, gallery, await file());
    const key = bucket.objects.put.mock.calls[0]![0];
    await staged?.discardIfRejected?.(error);
    expect(bucket.objects.delete).toHaveBeenCalledExactlyOnceWith(key);
  }
);
it('preserves the new object when the write outcome is unknown', async () => {
  const bucket = storage();
  const staged = await prepareProductImage(bucket, gallery, await file());
  await staged?.discardIfRejected?.(new Error('lost response'));
  expect(bucket.objects.delete).not.toHaveBeenCalled();
});
