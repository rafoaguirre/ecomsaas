import { describe, it, expect, beforeEach } from 'vitest';
import { S3Storage, InMemoryStorage, StorageError, createStorage } from './index';

describe('InMemoryStorage', () => {
  let storage: InMemoryStorage;

  beforeEach(() => {
    storage = new InMemoryStorage();
  });

  it('should put and get objects', async () => {
    await storage.put('test.txt', 'Hello World', { contentType: 'text/plain' });

    const obj = await storage.get('test.txt');
    expect(obj).toBeDefined();
    expect(obj?.data.toString()).toBe('Hello World');
    expect(obj?.metadata.contentType).toBe('text/plain');
    expect(obj?.metadata.size).toBe(11);
  });

  it('should handle Buffer data', async () => {
    const buffer = Buffer.from('Binary data', 'utf-8');
    await storage.put('data.bin', buffer);

    const obj = await storage.get('data.bin');
    expect(obj?.data).toEqual(buffer);
  });

  it('should return undefined for non-existent objects', async () => {
    const obj = await storage.get('non-existent.txt');
    expect(obj).toBeUndefined();
  });

  it('should delete objects', async () => {
    await storage.put('test.txt', 'Hello');
    await storage.delete('test.txt');

    const obj = await storage.get('test.txt');
    expect(obj).toBeUndefined();
  });

  it('should check if object exists', async () => {
    await storage.put('test.txt', 'Hello');

    expect(await storage.exists('test.txt')).toBe(true);
    expect(await storage.exists('non-existent.txt')).toBe(false);
  });

  it('should list all objects', async () => {
    await storage.put('file1.txt', 'Content 1');
    await storage.put('file2.txt', 'Content 2');
    await storage.put('folder/file3.txt', 'Content 3');

    const keys = await storage.list();
    expect(keys).toHaveLength(3);
    expect(keys).toContain('file1.txt');
    expect(keys).toContain('file2.txt');
    expect(keys).toContain('folder/file3.txt');
  });

  it('should list objects with prefix', async () => {
    await storage.put('images/photo1.jpg', 'Photo 1');
    await storage.put('images/photo2.jpg', 'Photo 2');
    await storage.put('docs/file.pdf', 'Document');

    const imageKeys = await storage.list('images/');
    expect(imageKeys).toHaveLength(2);
    expect(imageKeys).toContain('images/photo1.jpg');
    expect(imageKeys).toContain('images/photo2.jpg');
  });

  it('should generate signed URLs', async () => {
    await storage.put('test.txt', 'Hello');

    const url = await storage.getSignedUrl('test.txt', 3600);
    expect(url).toBe('memory://test.txt');
  });

  it('should clear all objects', async () => {
    await storage.put('file1.txt', 'Content 1');
    await storage.put('file2.txt', 'Content 2');

    storage.clear();

    const keys = await storage.list();
    expect(keys).toHaveLength(0);
  });

  it('should throw StorageError for empty key', async () => {
    await expect(storage.put('', 'data')).rejects.toThrow(StorageError);
    await expect(storage.get('')).rejects.toThrow(StorageError);
    await expect(storage.delete('')).rejects.toThrow(StorageError);
    await expect(storage.exists('')).rejects.toThrow(StorageError);
  });

  it('should throw StorageError for non-string key', async () => {
    await expect(storage.put(null as any, 'data')).rejects.toThrow(StorageError);
    await expect(storage.put(null as any, 'data')).rejects.toThrow(
      'Storage key must be a non-empty string'
    );
  });

  it('should prevent mutation of stored buffer', async () => {
    const buffer = Buffer.from('original');
    await storage.put('test.bin', buffer);

    // Mutate the original buffer
    buffer.write('modified', 0);

    // Stored data should not be affected
    const obj = await storage.get('test.bin');
    expect(obj?.data.toString()).toBe('original');
  });

  it('should prevent mutation of returned buffer', async () => {
    await storage.put('test.bin', Buffer.from('original'));

    const obj1 = await storage.get('test.bin');
    obj1?.data.write('modified', 0);

    // Second get should return original data
    const obj2 = await storage.get('test.bin');
    expect(obj2?.data.toString()).toBe('original');
  });
});

describe('createStorage', () => {
  it('uses the bucket region for AWS S3 without a custom endpoint', async () => {
    const storage = createStorage({
      type: 's3',
      bucket: 'fixture',
      region: 'ca-central-1',
      s3: { accessKeyId: 'example', secretAccessKey: 'example' },
    });
    const url = new URL(await storage.getSignedUrl('products/image.webp'));
    expect(url.origin).toBe('https://fixture.s3.ca-central-1.amazonaws.com');
    expect(url.pathname).toBe('/products/image.webp');
    expect(url.searchParams.get('X-Amz-Credential')).toContain('/ca-central-1/s3/');
  });

  it('preserves nested S3 settings for path-style endpoints', async () => {
    const storage = createStorage({
      type: 's3',
      s3: {
        bucket: 'fixture',
        endpoint: 'https://storage.example.test',
        region: 'auto',
        forcePathStyle: true,
        accessKeyId: 'example',
        secretAccessKey: 'example',
      },
    });
    const url = new URL(await storage.getSignedUrl('products/image.webp'));
    expect(url.origin).toBe('https://storage.example.test');
    expect(url.pathname).toBe('/fixture/products/image.webp');
    expect(url.searchParams.get('X-Amz-Credential')).toContain('/auto/s3/');
  });

  it('should create memory storage by default', async () => {
    const storage = createStorage();
    await storage.put('test.txt', 'Hello');
    const obj = await storage.get('test.txt');
    expect(obj?.data.toString()).toBe('Hello');
  });

  it('should create memory storage when specified', async () => {
    const storage = createStorage({ type: 'memory' });
    await storage.put('test.txt', 'Hello');
    const obj = await storage.get('test.txt');
    expect(obj?.data.toString()).toBe('Hello');
  });
});

it('binds PUT signatures to the requested content type', async () => {
  const storage = new S3Storage({
    bucket: 'fixture',
    region: 'us-east-1',
    endpoint: 'https://storage.example.test',
    accessKeyId: 'example',
    secretAccessKey: 'example',
    forcePathStyle: true,
  });
  const url = new URL(await storage.getPresignedUploadUrl('products/img.png', 'image/png', 600));
  expect(url.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toContain('content-type');
  expect(url.searchParams.get('X-Amz-Expires')).toBe('600');
  expect([...url.searchParams.keys()].filter((key) => /checksum/i.test(key))).toEqual([]);
  expect(url.href).not.toEqual(await storage.getSignedUrl('products/img.png', 600));
});
