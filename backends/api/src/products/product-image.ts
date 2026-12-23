import { BadRequestException } from '@nestjs/common';
import { PRODUCT_IMAGE_MAX_BYTES } from '@ecomsaas/contracts';
import sharp from 'sharp';

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
// libpng may silently read only the first frame of an APNG. Its animation
// control chunk has an eight-byte payload and must precede the first IDAT.
const animationControl = Buffer.from('000000086163544c', 'hex');

function matchesSignature(buffer: Buffer, mimetype: string): boolean {
  switch (mimetype) {
    case 'image/jpeg':
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case 'image/png':
      return buffer.subarray(0, 8).equals(pngSignature) && !buffer.includes(animationControl);
    case 'image/webp':
      return (
        buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP'
      );
    default:
      return false;
  }
}

export async function encodeProductImage(file: {
  buffer: Buffer;
  mimetype: string;
}): Promise<Buffer> {
  const { buffer, mimetype } = file;
  const invalid = new BadRequestException(
    'Choose a valid, still JPEG, PNG or WebP image up to 4 MiB and 16 megapixels.'
  );
  if (buffer.length > PRODUCT_IMAGE_MAX_BYTES || !matchesSignature(buffer, mimetype)) throw invalid;

  try {
    const image = sharp(buffer, { limitInputPixels: 16_000_000, failOn: 'warning' });
    const info = await image.metadata();
    if (info.mediaType !== mimetype || (info.pages ?? 1) !== 1 || info.delay) throw invalid;

    // Only publish freshly encoded pixels. Sharp drops EXIF (including GPS)
    // and other metadata by default, so apply the orientation first.
    return await image
      .autoOrient()
      .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    throw invalid;
  }
}
