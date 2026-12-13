import type { MoneyDTO } from '../MoneyDTO';
import type { ProductAvailability } from '@ecomsaas/domain/enums';
import type { ImageUpload } from '@ecomsaas/domain/value-objects';

/**
 * Create product request
 */
export interface CreateProductRequest {
  storeId: string;
  name: string;
  description?: string;
  price: MoneyDTO;
  compareAtPrice?: MoneyDTO;
  images?: ImageUpload[];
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
