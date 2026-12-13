import { S3Storage } from './S3Storage';
import {
  StorageError,
  InMemoryStorage,
  type StorageOptions,
  type Storage,
  type S3Config,
} from './Storage';
/**
 * Create a storage instance based on configuration.
 */
export function createStorage(options: StorageOptions & { s3?: S3Config } = {}): Storage {
  const type = options.type ?? 'memory';

  switch (type) {
    case 's3': {
      if (!options.s3?.bucket && !options.bucket) {
        throw new StorageError(
          'createStorage with type="s3" requires s3.bucket or bucket to be set'
        );
      }
      return new S3Storage({
        bucket: options.s3?.bucket ?? options.bucket ?? '',
        ...options.s3,
      });
    }
    case 'memory':
    default:
      return new InMemoryStorage();
  }
}
