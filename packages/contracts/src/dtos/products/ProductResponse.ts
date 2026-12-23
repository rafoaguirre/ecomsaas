import type { MoneyDTO } from '../MoneyDTO';
import type { ProductAvailability } from '@ecomsaas/domain/enums';
import type { Image } from '@ecomsaas/domain/value-objects';

/**
 * JSON-safe product variant for API responses
 */
export interface ProductVariantResponse {
  id: string;
  name: string;
  sku?: string;
  price?: MoneyDTO;
  inventory?: {
    quantity: number;
    trackQuantity: boolean;
  };
  attributes: Record<string, string>;
}

/**
 * Product response with JSON-safe money fields
 */
export interface ProductResponse {
  id: string;
  storeId: string;
  name: string;
  slug: string;
  description?: string;
  price: MoneyDTO;
  compareAtPrice?: MoneyDTO;
  images: Image[];
  categoryId?: string;
  supplierId?: string;
  availability: ProductAvailability;
  inventory?: {
    quantity: number;
    trackQuantity: boolean;
    lowStockThreshold?: number;
  };
  variants?: ProductVariantResponse[];
  tags: string[];
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  categoryName?: string;
  supplierName?: string;
  isLowStock?: boolean;
}

// Shopper responses omit stock counts, supplier details and arbitrary metadata.
export type CatalogProduct = Pick<
  ProductResponse,
  | 'id'
  | 'storeId'
  | 'name'
  | 'slug'
  | 'description'
  | 'price'
  | 'availability'
  | 'tags'
  | 'compareAtPrice'
> & {
  images: { src: string; main?: boolean; alt?: string }[];
};

/**
 * Product summary for lists
 */
export interface ProductSummary {
  id: string;
  name: string;
  slug: string;
  price: MoneyDTO;
  mainImage?: string;
  availability: string;
}

/**
 * Product list response
 */
export interface ProductListResponse {
  products: CatalogProduct[];
  totalCount: number;
}
