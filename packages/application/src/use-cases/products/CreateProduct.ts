import { ProductModel, NotFoundError, ValidationError, err } from '@ecomsaas/domain';
import type { CreateProductInput, Result } from '@ecomsaas/domain';
import type { ProductRepository, StoreRepository } from '../../ports';

/** A prerequisite lookup failed before any product write was attempted. */
export class ProductCreationCheckError extends Error {
  constructor() {
    super('Could not verify product details');
    this.name = 'ProductCreationCheckError';
  }
}

/**
 * CreateProduct Use Case
 *
 * Creates a new product in a store.
 *
 * Business Rules:
 * - Store must exist
 * - Product slug must be unique within the store
 * - All product invariants must be satisfied (enforced by ProductModel)
 *
 * @example
 * ```typescript
 * const createProduct = new CreateProduct(productRepository, storeRepository);
 * const result = await createProduct.execute({
 *   id: 'prod-123',
 *   storeId: 'store-456',
 *   name: 'Sample Product',
 *   slug: 'sample-product',
 *   price: { amount: 1999n, currency: 'USD' }
 * });
 *
 * if (result.isOk()) {
 *   const product = result.unwrap();
 *   console.log('Product created:', product.name);
 * }
 * ```
 */
export class CreateProduct {
  constructor(
    private readonly productRepository: ProductRepository,
    private readonly storeRepository: StoreRepository
  ) {}

  /**
   * Execute the use case.
   *
   * @param input - CreateProductInput containing all product data
   * @returns Result with ProductModel if successful, Error if validation fails
   */
  async execute(input: CreateProductInput): Promise<Result<ProductModel, Error>> {
    try {
      const storeResult = await this.storeRepository.findById(input.storeId);
      if (storeResult.isErr()) {
        return err(new NotFoundError('Store', input.storeId));
      }

      const slugExists = await this.productRepository.slugExists(input.storeId, input.slug);
      if (slugExists) {
        return err(
          new ValidationError(`Product slug '${input.slug}' is already taken in this store`, {
            field: 'slug',
          })
        );
      }
    } catch {
      return err(new ProductCreationCheckError());
    }

    let product: ProductModel;
    try {
      product = ProductModel.create(input);
    } catch (error) {
      return err(error as Error);
    }

    // A save can throw after the insert committed. Keep it outside the pre-insert checks.
    return this.productRepository.save(product);
  }
}
