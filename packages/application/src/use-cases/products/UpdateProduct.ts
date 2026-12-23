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
    lowStockThreshold?: number | null;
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

    // Merge from exactly the snapshot that persistence will compare under lock.
    // A null baseline represents the first time tracking is enabled.
    const original = expected?.inventory === undefined ? current.inventory : expected.inventory;
    const threshold =
      inventory?.lowStockThreshold === undefined
        ? original?.lowStockThreshold
        : inventory.lowStockThreshold;
    const updatedInventory = inventory && {
      trackQuantity: inventory.trackQuantity ?? original?.trackQuantity ?? false,
      quantity: inventory.quantity ?? original?.quantity ?? 0,
      ...(threshold != null && { lowStockThreshold: threshold }),
    };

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
