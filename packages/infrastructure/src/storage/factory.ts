import { S3Storage, type S3StorageOptions } from './S3Storage';
import { StorageError, InMemoryStorage, type StorageOptions, type Storage } from './Storage';

/**
 * Create a storage instance based on configuration.
 */
export function createStorage(
  options: StorageOptions & { s3?: Partial<S3StorageOptions> } = {}
): Storage {
  const type = options.type ?? 'memory';

  switch (type) {
    case 's3': {
      const bucket = options.s3?.bucket ?? options.bucket;
      if (!bucket) {
        throw new StorageError(
          'createStorage with type="s3" requires s3.bucket or bucket to be set'
        );
      }
      return new S3Storage({
        ...options.s3,
        bucket,
        region: options.s3?.region ?? options.region,
      });
    }
    case 'memory':
    default:
      return new InMemoryStorage();
  }
}
