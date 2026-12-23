import {
  BadRequestException,
  createParamDecorator,
  PayloadTooLargeException,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { PRODUCT_IMAGE_MAX_BYTES } from '@ecomsaas/contracts';
import type { Request } from 'express';

// Use Nest's guarded in-memory multipart reader for image saves only.
export class ProductUpload extends FileInterceptor('image', {
  limits: {
    files: 1,
    fields: 1,
    fieldSize: 100 * 1024,
    fileSize: PRODUCT_IMAGE_MAX_BYTES,
    parts: 2,
  },
}) {
  override async intercept(context: ExecutionContext, next: CallHandler) {
    try {
      return await super.intercept(context, next);
    } catch (error) {
      // Normalize parser errors across Multer versions without reflecting field names.
      if (error instanceof PayloadTooLargeException) throw error;
      if (
        error instanceof BadRequestException ||
        (error instanceof Error && error.name === 'MulterError')
      )
        throw new BadRequestException('Invalid product upload.');
      throw error;
    }
  }
}

export const ProductBody = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  const request = ctx.switchToHttp().getRequest<Request & { file?: unknown }>();
  if (!request.is('multipart/form-data')) return request.body;
  if (request.file && typeof request.body?.product === 'string') {
    try {
      return JSON.parse(request.body.product);
    } catch {
      throw new BadRequestException('Invalid product details.');
    }
  }
  throw new BadRequestException('Supply a product and an image.');
});
