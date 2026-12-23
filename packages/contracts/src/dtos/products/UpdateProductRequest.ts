import type { Product } from '@ecomsaas/domain/entities';
import type { MoneyDTO } from '../MoneyDTO';
import type { ProductAvailability } from '@ecomsaas/domain/enums';

/**
 * Update product request
 */
export interface UpdateProductRequest {
  /** Original vendor form values. Only changed fields are compared. */
  expected?: {
    name: string;
    description: string | null;
    price: MoneyDTO;
    tags: string[];
    availability: ProductAvailability;
    isActive: boolean;
    /** null means the editor saw a product without inventory. */
    inventory?: Product['inventory'] | null;
  };
  isActive?: boolean;
  name?: string;
  description?: string;
  price?: MoneyDTO;
  compareAtPrice?: MoneyDTO;
  /** Snapshot of the gallery seen by the editor. Required for replacement or removal. */
  imageVersion?: string;
  removeImage?: true;
  categoryId?: string;
  supplierId?: string;
  availability?: ProductAvailability;
  inventory?: {
    trackQuantity?: boolean;
    quantity?: number;
    /** null clears a custom threshold. */
    lowStockThreshold?: number | null;
  };
  tags?: string[];
  metadata?: Record<string, unknown>;
}
