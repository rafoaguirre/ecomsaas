import { crc32 } from 'node:zlib';
import { BadRequestException } from '@nestjs/common';
import { PRODUCT_IMAGE_MAX_BYTES } from '@ecomsaas/contracts';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { encodeProductImage } from './product-image';

function sample(width = 24, height = 16) {
  return sharp({ create: { width, height, channels: 3, background: '#15708e' } });
}

describe('encodeProductImage', () => {
  it.each(['jpeg', 'png', 'webp'] as const)(
    're-encodes %s without enlarging it',
    async (format) => {
      const buffer = await sample().toFormat(format).toBuffer();
      const encoded = await encodeProductImage({ buffer, mimetype: `image/${format}` });
      expect(await sharp(encoded).metadata()).toMatchObject({
        format: 'webp',
        width: 24,
        height: 16,
      });
    }
  );

  it('applies camera orientation, constrains dimensions and discards metadata', async () => {
    const buffer = await sample(3200, 1200).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const encoded = await encodeProductImage({ buffer, mimetype: 'image/jpeg' });
    const info = await sharp(encoded).metadata();
    expect(info).toMatchObject({ width: 600, height: 1600, hasProfile: false });
    expect(info.exif).toBeUndefined();
    expect(info.orientation).toBeUndefined();
  });

  it('rejects empty, mislabeled, malformed and oversized input with a generic error', async () => {
    const png = await sample().png().toBuffer();
    const oversized = Buffer.alloc(PRODUCT_IMAGE_MAX_BYTES + 1);
    png.copy(oversized);
    for (const [buffer, mimetype] of [
      [Buffer.alloc(0), 'image/jpeg'],
      [Buffer.from('<svg/>'), 'image/png'],
      [Buffer.from('<svg/>'), 'image/svg+xml'],
      [png, 'image/jpeg'],
      [png.subarray(0, 35), 'image/png'],
      [oversized, 'image/png'],
    ] as const) {
      await expect(encodeProductImage({ buffer, mimetype })).rejects.toMatchObject({
        message: expect.stringMatching(/^Choose a valid/),
      });
    }
  });

  it('rejects images exceeding the pixel limit even when compressed below the byte limit', async () => {
    const buffer = await sample(4001, 4000).jpeg().toBuffer();
    expect(buffer.length).toBeLessThan(PRODUCT_IMAGE_MAX_BYTES);
    await expect(encodeProductImage({ buffer, mimetype: 'image/jpeg' })).rejects.toThrow(
      BadRequestException
    );
  });

  it('rejects multi-frame WebP', async () => {
    const buffer = await sharp(Buffer.from([255, 0, 0, 0, 0, 255]), {
      raw: { width: 1, height: 2, pageHeight: 1, channels: 3 },
    })
      .webp({ delay: [100, 100] })
      .toBuffer();
    expect((await sharp(buffer).metadata()).pages).toBe(2);
    await expect(encodeProductImage({ buffer, mimetype: 'image/webp' })).rejects.toThrow(
      BadRequestException
    );
  });

  it('rejects a PNG animation control chunk even when the decoder exposes only a still image', async () => {
    const png = await sample().png().toBuffer();
    const control = Buffer.alloc(20);
    control.writeUInt32BE(8, 0);
    control.write('acTL', 4);
    control.writeUInt32BE(2, 8);
    control.writeUInt32BE(crc32(control.subarray(4, 16)), 16);
    // Insert the chunk immediately after IHDR.
    const buffer = Buffer.concat([png.subarray(0, 33), control, png.subarray(33)]);
    await expect(encodeProductImage({ buffer, mimetype: 'image/png' })).rejects.toThrow(
      BadRequestException
    );
  });
});
