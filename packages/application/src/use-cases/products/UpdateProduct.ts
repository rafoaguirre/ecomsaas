import type { ProductAvailability } from '@ecomsaas/domain/enums';
import type { Money, Image } from '@ecomsaas/domain/value-objects';
import type { ProductModel, Result } from '@ecomsaas/domain';
import { err } from '@ecomsaas/domain';
import type { ProductRepository, ProductEditBaseline } from '../../ports';

export interface UpdateProductInput {
  product: ProductModel;
  expected?: ProductEditBaseline;
  isActive?: boolean;
  name?: string;
  description?: string;
  price?: Money;
  compareAtPrice?: Money;
  images?: Image[];
  categoryId?: string;
  supplierId?: string;
  availability?: ProductAvailability;
  inventory?: {
    trackQuantity?: boolean;
    quantity?: number;
    lowStockThreshold?: number;
  };
  tags?: string[];
  metadata?: Record<string, unknown>;
}

/**
 * UpdateProduct use case.
 *
 * Uses the authorized product snapshot, applies edits via the aggregate
 * (preserving invariants via the constructor validation), then persists.
 */
export class UpdateProduct {
  constructor(private readonly productRepository: Pick<ProductRepository, 'updateCatalog'>) {}

  async execute(input: UpdateProductInput): Promise<Result<ProductModel, Error>> {
    const { product: current, expected, inventory, metadata, ...fields } = input;

    const updatedInventory =
      inventory !== undefined
        ? {
            trackQuantity: inventory.trackQuantity ?? current.inventory?.trackQuantity ?? false,
            quantity: inventory.quantity ?? current.inventory?.quantity ?? 0,
            ...(inventory.lowStockThreshold !== undefined
              ? { lowStockThreshold: inventory.lowStockThreshold }
              : current.inventory?.lowStockThreshold !== undefined
                ? { lowStockThreshold: current.inventory.lowStockThreshold }
                : {}),
          }
        : current.inventory;

    try {
      const updated = current.editCatalog({ ...fields, inventory: updatedInventory, metadata });
      return this.productRepository.updateCatalog(
        current,
        {
          ...fields,
          inventory: inventory === undefined ? undefined : updated.inventory,
          metadata: metadata === undefined ? undefined : updated.metadata,
        },
        expected
      );
    } catch (error) {
      return err(error as Error);
    }
  }
}
