import type { MoneyDTO } from '../MoneyDTO';
import type { ProductAvailability } from '@ecomsaas/domain/enums';
// Multipart product writes use a JSON product field and one image file.
export const PRODUCT_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
export const PRODUCT_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

/**
 * Create product request
 */
export interface CreateProductRequest {
  storeId: string;
  name: string;
  description?: string;
  price: MoneyDTO;
  compareAtPrice?: MoneyDTO;
  categoryId?: string;
  supplierId?: string;
  availability?: ProductAvailability;
  inventory?: {
    trackQuantity: boolean;
    quantity?: number;
    lowStockThreshold?: number;
  };
  variants?: Array<{
    name: string;
    sku?: string;
    price?: MoneyDTO;
    attributes: Record<string, string>;
  }>;
  tags?: string[];
  metadata?: Record<string, unknown>;
}
