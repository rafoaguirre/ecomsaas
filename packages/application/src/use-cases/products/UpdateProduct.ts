import type { ProductAvailability } from '@ecomsaas/domain/enums';
import type { Money, Image } from '@ecomsaas/domain/value-objects';
import type { ProductModel, Result, NotFoundError } from '@ecomsaas/domain';
import { err } from '@ecomsaas/domain';
import type { ProductRepository } from '../../ports';

export interface UpdateProductInput {
  id: string;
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
 * Loads the product, applies editable fields via the aggregate
 * (preserving invariants via the constructor validation), then persists.
 */
export class UpdateProduct {
  constructor(
    private readonly productRepository: Pick<ProductRepository, 'findById' | 'updateCatalog'>
  ) {}

  async execute(input: UpdateProductInput): Promise<Result<ProductModel, NotFoundError | Error>> {
    const findResult = await this.productRepository.findById(input.id);

    if (findResult.isErr()) {
      return err(findResult.error);
    }

    const current = findResult.value;

    const updatedInventory =
      input.inventory !== undefined
        ? {
            trackQuantity:
              input.inventory.trackQuantity ?? current.inventory?.trackQuantity ?? false,
            quantity: input.inventory.quantity ?? current.inventory?.quantity ?? 0,
            ...(input.inventory.lowStockThreshold !== undefined
              ? { lowStockThreshold: input.inventory.lowStockThreshold }
              : current.inventory?.lowStockThreshold !== undefined
                ? { lowStockThreshold: current.inventory.lowStockThreshold }
                : {}),
          }
        : current.inventory;

    try {
      const updated = current.editCatalog({ ...input, inventory: updatedInventory });
      return this.productRepository.updateCatalog(updated, {
        isActive: input.isActive,
        inventoryChanged: input.inventory !== undefined,
        previousInventory: current.inventory,
      });
    } catch (error) {
      return err(error as Error);
    }
  }
}
