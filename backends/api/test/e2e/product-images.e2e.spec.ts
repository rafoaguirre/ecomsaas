import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { buffer } from 'node:stream/consumers';
import { PRODUCT_IMAGE_MAX_BYTES } from '@ecomsaas/contracts';
import { ok } from '@ecomsaas/domain';
import sharp from 'sharp';
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCT_STORAGE } from '../../src/products/product.tokens';
import { STORE_REPOSITORY } from '../../src/stores/store.tokens';
import { VENDOR_PROFILE_REPOSITORY } from '../../src/vendors/vendor.tokens';
import {
  authHeader,
  buildStore,
  buildVendorProfile,
  createTestApp,
  type TestApp,
} from '../helpers';

describe('Product images (HTTP)', () => {
  const path = '/api/v1/products';
  const productId = '00000000-0000-4000-a000-000000000001';
  const storeId = '00000000-0000-4000-a000-000000000002';
  const product = { storeId, name: 'Cup', price: { amount: '550', currency: 'CAD' } };
  const publicBase = 'https://images.example.test/catalog';
  const objects = { put: vi.fn(), delete: vi.fn() };
  const owner = buildVendorProfile();
  const store = buildStore({ id: storeId, vendorProfileId: owner.id });
  const findById = vi.fn();
  let test: TestApp;
  let png: Buffer;

  function start(enabled: boolean) {
    return createTestApp({
      customize: (builder) =>
        builder
          .overrideProvider(PRODUCT_STORAGE)
          .useValue(enabled ? { publicBase, objects } : null)
          .overrideProvider(STORE_REPOSITORY)
          .useValue({ findById })
          .overrideProvider(VENDOR_PROFILE_REPOSITORY)
          .useValue({ findByUserId: async () => ok(owner) }),
    });
  }

  function create() {
    return request(test.app.getHttpServer()).post(path).set('Authorization', authHeader());
  }

  function createWithImage() {
    return create().field('product', JSON.stringify(product)).attach('image', png, 'photo.png');
  }

  beforeAll(async () => {
    png = await sharp({ create: { width: 3, height: 2, channels: 3, background: 'green' } })
      .png()
      .toBuffer();
  });

  beforeEach(async () => {
    test = await start(true);
    vi.clearAllMocks();
    findById.mockResolvedValue(ok(store));
    objects.delete.mockResolvedValue(undefined);
  });

  afterEach(async () => test?.close());

  it('publishes only the approved origin in the protected upload settings', async () => {
    const api = request(test.app.getHttpServer());
    await api.get(path + '/images/config').expect(401);
    await api
      .get(path + '/images/config')
      .set('Authorization', authHeader())
      .expect(200, { origin: new URL(publicBase).origin });
  });

  it('accepts the byte limit and creates a product using only a generated public WebP URL', async () => {
    const db = test.supabaseClient.__queryBuilder;
    db.single.mockImplementationOnce(async () => ({
      data: db.insert.mock.calls[0]![0],
      error: null,
    }));
    const atLimit = Buffer.alloc(PRODUCT_IMAGE_MAX_BYTES);
    png.copy(atLimit);
    const res = await create()
      .field('product', JSON.stringify(product))
      .attach('image', atLimit, 'private-name.png')
      .expect(201);

    expect(objects.put).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^products\/[a-f0-9-]{36}\.webp$/),
      expect.any(Buffer),
      { contentType: 'image/webp' }
    );
    const [key, data] = objects.put.mock.calls[0]!;
    expect((await sharp(data).metadata()).format).toBe('webp');
    const images = [
      { src: publicBase + '/' + key, directory: 'products', type: 'image/webp', main: true },
    ];
    expect(db.insert).toHaveBeenCalledWith(expect.objectContaining({ store_id: storeId, images }));
    expect(res.body.images).toEqual(images);
    expect(res.text).not.toContain('private-name');

    db.maybeSingle.mockResolvedValueOnce({ data: db.insert.mock.calls[0]![0], error: null });
    const catalog = await request(test.app.getHttpServer())
      .get(path + '/' + res.body.id)
      .expect(200);
    expect(catalog.body.images).toEqual([{ src: publicBase + '/' + key, main: true }]);
  });

  it.each(['store', 'slug'])(
    'discards the new upload when the %s lookup throws before insert',
    async (lookup) => {
      const db = test.supabaseClient.__queryBuilder;
      if (lookup === 'store') {
        // Ownership succeeds before upload. The create use case checks the store again.
        findById
          .mockResolvedValueOnce(ok(store))
          .mockRejectedValueOnce(new Error('private lookup'));
      } else {
        db.returns.mockResolvedValueOnce({ data: null, error: { message: 'private lookup' } });
      }

      const res = await createWithImage().expect(500);

      expect(res.body.message).toBe('Internal server error');
      expect(res.text).not.toContain('private lookup');
      expect(db.insert).not.toHaveBeenCalled();
      expect(objects.put).toHaveBeenCalledTimes(1);
      expect(objects.delete).toHaveBeenCalledExactlyOnceWith(objects.put.mock.calls[0]![0]);
    }
  );

  it.each(['throws', 'returns'])(
    'keeps the upload when the insert %s a transport error',
    async (outcome) => {
      const db = test.supabaseClient.__queryBuilder;
      if (outcome === 'throws') {
        db.single.mockRejectedValueOnce(new Error('lost insert response'));
      } else {
        db.single.mockResolvedValueOnce({ data: null, error: { code: 'transport' } });
      }
      await createWithImage().expect(500);
      expect(db.insert).toHaveBeenCalledTimes(1);
      expect(objects.put).toHaveBeenCalledTimes(1);
      expect(objects.delete).not.toHaveBeenCalled();
    }
  );

  it('preserves the duplicate slug error if deleting the rejected upload fails', async () => {
    const db = test.supabaseClient.__queryBuilder;
    objects.delete.mockRejectedValueOnce(new Error('cleanup failed'));
    db.single.mockResolvedValueOnce({ data: null, error: { code: '23505' } });
    const res = await createWithImage().expect(400);
    expect(res.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Product already exists.',
    });
    expect(res.text).not.toContain('cleanup failed');
    expect(objects.delete).toHaveBeenCalledExactlyOnceWith(objects.put.mock.calls[0]![0]);
  });

  it('replaces the main image under the catalog lock and preserves the rest of the gallery', async () => {
    const { rpc, __queryBuilder: db } = test.supabaseClient;
    const extra = { src: '/catalog/detail.webp', main: false };
    const images = [extra, { src: '/catalog/front.webp', main: true }];
    const imageVersion = createHash('sha256').update(JSON.stringify(images)).digest('hex');
    const row = {
      id: productId,
      store_id: storeId,
      name: 'Cup',
      slug: 'cup',
      price_amount: '550',
      price_currency: 'CAD',
      availability: 'AVAILABLE',
      images,
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
    };
    db.maybeSingle.mockResolvedValueOnce({ data: row, error: null });
    db.single.mockImplementationOnce(async () => ({
      data: { ...row, ...rpc.mock.calls[0]![1].p_changes },
      error: null,
    }));
    const res = await request(test.app.getHttpServer())
      .put(path + '/' + productId)
      .set('Authorization', authHeader())
      .field('product', JSON.stringify({ imageVersion }))
      .attach('image', png, 'replacement.png')
      .expect(200);

    const next = {
      src: publicBase + '/' + objects.put.mock.calls[0]![0],
      directory: 'products',
      type: 'image/webp',
      main: true,
    };
    expect(rpc).toHaveBeenCalledWith('edit_catalog_product', {
      p_id: productId,
      p_store_id: storeId,
      p_expected: { images },
      p_changes: { images: [next, extra] },
    });
    expect(res.body.images).toEqual([next, extra]);
    expect(objects.delete).not.toHaveBeenCalled();
  });

  it('refuses anonymous, customer and cross-store writes before touching storage', async () => {
    const api = request(test.app.getHttpServer());
    const payload = JSON.stringify(product);
    await api.post(path).field('product', payload).attach('image', png, 'cup.png').expect(401);
    await api
      .post(path)
      .set('Authorization', authHeader('buyer', { role: 'Customer' }))
      .field('product', payload)
      .attach('image', png, 'cup.png')
      .expect(403);
    findById.mockResolvedValueOnce(ok({ ...store, vendorProfileId: 'different-owner' }));
    await create().field('product', payload).attach('image', png, 'cup.png').expect(403);
    expect(objects.put).not.toHaveBeenCalled();
    expect(test.supabaseClient.__queryBuilder.insert).not.toHaveBeenCalled();
  });

  it('rejects missing files, malformed data and oversized uploads without creating products', async () => {
    const payload = JSON.stringify(product);
    await create().field('product', payload).expect(400);
    await create().field('product', '{').attach('image', png, 'cup.png').expect(400);
    await create()
      .field('product', payload)
      .attach('image', Buffer.from('<svg/>'), 'cup.png')
      .expect(400);
    await create()
      .field('product', payload)
      .attach('image', Buffer.alloc(PRODUCT_IMAGE_MAX_BYTES + 1), 'large.png')
      .expect(413);
    expect(objects.put).not.toHaveBeenCalled();
    expect(test.supabaseClient.__queryBuilder.insert).not.toHaveBeenCalled();
  });

  it('rejects unexpected and duplicate file fields before looking up the product', async () => {
    const edit = () =>
      request(test.app.getHttpServer())
        .put(path + '/' + productId)
        .set('Authorization', authHeader())
        .field('product', '{}');
    await edit().attach('other', png, 'cup.png').expect(400);
    await edit().attach('image', png, 'cup.png').attach('image', png, 'second.png').expect(400);
    expect(test.supabaseClient.from).not.toHaveBeenCalled();
    expect(objects.put).not.toHaveBeenCalled();
  });

  it('blocks direct storage signing and untrusted image metadata in JSON', async () => {
    const api = request(test.app.getHttpServer());
    const images = [{ url: 'https://images.example.test/unverified.png', main: true }];
    await create()
      .send({ ...product, images })
      .expect(400);
    await api
      .put(path + '/' + productId)
      .set('Authorization', authHeader())
      .send({ images })
      .expect(400);
    await api
      .post(path + '/images/presigned-url')
      .set('Authorization', authHeader())
      .send({ contentType: 'image/png', filename: 'cup.png' })
      .expect(404);
    expect(objects.put).not.toHaveBeenCalled();
    expect(test.supabaseClient.rpc).not.toHaveBeenCalled();
  });

  it('refuses partial saves when storage is disabled but still creates products without images', async () => {
    const disabled = await start(false);
    try {
      const api = request(disabled.app.getHttpServer());
      await api
        .get(path + '/images/config')
        .set('Authorization', authHeader())
        .expect(200, { origin: null });
      await api
        .post(path)
        .set('Authorization', authHeader())
        .field('product', JSON.stringify(product))
        .attach('image', png, 'cup.png')
        .expect(503);
      const db = disabled.supabaseClient.__queryBuilder;
      expect(db.insert).not.toHaveBeenCalled();
      db.single.mockImplementationOnce(async () => ({
        data: db.insert.mock.calls[0]![0],
        error: null,
      }));
      await api.post(path).set('Authorization', authHeader()).send(product).expect(201);
      expect(db.insert).toHaveBeenCalledWith(expect.objectContaining({ images: [] }));
    } finally {
      await disabled.close();
    }
  });
});

it('signs path-style uploads, publishes the read URL and deletes only rejected uploads', async () => {
  const requests: {
    method?: string;
    path?: string;
    type?: string;
    checksum?: string | string[];
    signedForAuto: boolean;
    data: Buffer;
  }[] = [];
  const bucket = createServer(async (req, res) => {
    requests.push({
      method: req.method,
      path: req.url?.split('?')[0],
      checksum: req.headers['x-amz-checksum-crc64nvme'],
      signedForAuto: !!req.headers.authorization?.includes('/auto/s3/aws4_request'),
      type: req.headers['content-type'],
      data: await buffer(req),
    });
    res.writeHead(200).end();
  });
  bucket.listen(0, '127.0.0.1');
  await once(bucket, 'listening');
  let fixture: TestApp | undefined;
  try {
    const address = bucket.address();
    if (!address || typeof address === 'string') throw new Error('Missing test listener');
    const cdn = 'https://images.example.test';
    vi.stubEnv('STORAGE_PROVIDER', 's3');
    vi.stubEnv('STORAGE_BUCKET', 'fixture');
    vi.stubEnv('STORAGE_ENDPOINT', 'http://127.0.0.1:' + address.port);
    vi.stubEnv('STORAGE_FORCE_PATH_STYLE', 'true');
    vi.stubEnv('STORAGE_REGION', 'auto');
    vi.stubEnv('STORAGE_PUBLIC_BASE_URL', cdn + '/catalog/');
    vi.stubEnv('STOREFRONT_IMAGE_ORIGINS', cdn);
    vi.stubEnv('AWS_ACCESS_KEY_ID', randomUUID());
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', randomUUID());
    const store = buildStore({ id: randomUUID() });
    fixture = await createTestApp({
      customize: (builder) =>
        builder.overrideProvider(STORE_REPOSITORY).useValue({ findById: async () => ok(store) }),
    });
    const db = fixture.supabaseClient.__queryBuilder;
    db.single.mockImplementationOnce(async () => ({
      data: db.insert.mock.calls[0]![0],
      error: null,
    }));
    const photo = await sharp({
      create: { width: 12, height: 7, channels: 3, background: 'green' },
    })
      .png()
      .toBuffer();
    const api = request(fixture.app.getHttpServer());
    const save = () =>
      api
        .post('/api/v1/products')
        .set('Authorization', authHeader('admin', { role: 'Admin' }))
        .field(
          'product',
          JSON.stringify({
            storeId: store.id,
            name: 'Cup',
            price: { amount: '550', currency: 'CAD' },
          })
        )
        .attach('image', photo, 'cup.png');
    const result = await save().expect(201);
    expect(requests).toHaveLength(1);
    const upload = requests[0]!;
    expect(upload.signedForAuto).toBe(true);
    expect(upload.checksum).toMatch(/^[A-Za-z0-9+/]{11}=$/);
    expect(upload.method).toBe('PUT');
    expect(upload.type).toBe('image/webp');
    expect(upload.data.toString('ascii', 8, 12)).toBe('WEBP');
    const path = upload.path;
    expect(path).toMatch(/^\/fixture\/products\/[a-f0-9-]{36}\.webp$/);
    const src = cdn + '/catalog' + path?.slice('/fixture'.length);
    expect(result.body.images[0].src).toBe(src);
    db.maybeSingle.mockResolvedValueOnce({ data: db.insert.mock.calls[0]![0], error: null });
    const listing = await api.get('/api/v1/products/' + result.body.id).expect(200);
    expect(listing.body.images).toEqual([{ src, main: true }]);

    db.single.mockResolvedValueOnce({ data: null, error: { code: '23505' } });
    await save().expect(400);
    expect(requests.map((req) => req.method)).toEqual(['PUT', 'PUT', 'DELETE']);
    expect(requests[1]!.path).not.toBe(path);
    expect(requests[2]!.path).toBe(requests[1]!.path);
  } finally {
    vi.unstubAllEnvs();
    bucket.close();
    await fixture?.close();
  }
});
