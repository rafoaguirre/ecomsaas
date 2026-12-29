import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { ProductCreationCheckError } from '@ecomsaas/application/use-cases';
import { PublicServiceUnavailableException } from '../common/public-service-unavailable.exception';
import { ConcurrencyError, DomainError, type Image } from '@ecomsaas/domain';
import { encodeProductImage } from './product-image';

export type ProductFile = { buffer: Buffer; mimetype: string };
export interface ProductImageStorage {
  publicBase: string;
  objects: {
    put(key: string, data: Buffer, metadata: { contentType: string }): Promise<void>;
    delete(key: string): Promise<void>;
  };
}

// Only an explicitly approved public read URL can be stored in the catalog.
// Never derive a URL from bucket credentials, the write endpoint or a signed link.
export function publicImageBase(base?: string, allowlist?: string) {
  const input = allowlist?.trim();
  if (!base || !input || input.length > 2048 || base.length > 512) return;
  try {
    // Reject the whole list when the clients would disable external images.
    const origins = input.split(',').map((value) => value.trim());
    for (const value of origins) {
      const url = new URL(value);
      if (
        url.protocol !== 'https:' ||
        url.origin !== value ||
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname) ||
        /\.(?:localhost|local|internal|home|lan|arpa|localdomain)$/.test(url.hostname) ||
        url.port === '0'
      )
        return;
    }
    const url = new URL(base);
    if (
      !origins.includes(url.origin) ||
      !/^(?:\/[a-zA-Z0-9_-]+)*\/?$/.test(url.pathname) ||
      base.replace(/\/$/, '') !== url.origin + url.pathname.replace(/\/$/, '')
    )
      return;
    return base.replace(/\/$/, '');
  } catch {
    return;
  }
}

// The editor sends a digest, never the old gallery or an arbitrary image URL.
// Persistence also compares this exact snapshot under the existing catalog lock.
export function checkImageEdit(
  current: Image[],
  version: string | undefined,
  remove: boolean,
  replacing: boolean
) {
  if (remove && replacing) throw new BadRequestException('Choose one image change.');
  if (!remove && !replacing && !version) return;
  if (!version || (!remove && !replacing)) throw new BadRequestException('Missing image edit.');
  if (version !== createHash('sha256').update(JSON.stringify(current)).digest('hex')) {
    throw new ConcurrencyError('Product image changed during editing');
  }
}

export async function prepareProductImage(
  storage: ProductImageStorage | null,
  current: Image[],
  file?: ProductFile,
  remove = false
) {
  if (!file && !remove) return undefined;
  // Choose from the same entries as the shopper projection, but keep the
  // original array indices so malformed legacy entries survive the edit.
  const hasSource = (image: Image) => typeof image?.src === 'string';
  const primary = current.findIndex((image) => hasSource(image) && image.main === true);
  const index = primary < 0 ? current.findIndex(hasSource) : primary;
  const remaining = current.filter((_, i) => i !== index);
  if (!file) return { images: remaining };

  if (!storage) throw new PublicServiceUnavailableException('imagesDisabled');
  const data = await encodeProductImage(file);
  const key = 'products/' + randomUUID() + '.webp';
  try {
    await storage.objects.put(key, data, { contentType: 'image/webp' });
  } catch {
    throw new PublicServiceUnavailableException('imageStorage');
  }

  const image: Image = {
    src: storage.publicBase + '/' + key,
    directory: 'products',
    type: 'image/webp',
    main: true,
  };
  return {
    images: [image, ...remaining],
    // A transport error can mean that the DB committed but the reply was lost.
    // Only undo a new write on a definitive rejection. Never delete old artwork.
    async discardIfRejected(error: Error) {
      if (error instanceof DomainError || error instanceof ProductCreationCheckError) {
        await storage.objects.delete(key).catch(() => undefined);
      }
    },
  };
}
