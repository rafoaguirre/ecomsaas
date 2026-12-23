import { Inject, Injectable } from '@nestjs/common';
import {
  GetProduct,
  CreateProduct,
  UpdateProduct,
  type UpdateProductInput,
} from '@ecomsaas/application/use-cases';
import type { ProductRepository } from '@ecomsaas/application/ports';
import type { IdGenerator } from '@ecomsaas/application/ports';
import {
  checkImageEdit,
  prepareProductImage,
  type ProductImageStorage,
  type ProductFile,
} from './product-images';
import type {
  CreateProductRequest,
  UpdateProductRequest,
  CatalogProduct,
  ProductResponse,
  ProductListResponse,
  ProductSearchQuery,
  ProductSearchResponse,
} from '@ecomsaas/contracts';
import type { ProductModel, CurrencyCode } from '@ecomsaas/domain';
import type { AuthUser } from '../auth/types/auth-user';
import { PRODUCT_REPOSITORY, PRODUCT_STORAGE } from './product.tokens';
import { OwnershipVerifier } from '../common/authorization/ownership-verifier';
import {
  toCatalogProduct,
  toProductResponse,
  toProductListResponse,
  toProductSearchResponse,
} from './dto/product.mapper';

import { clampOffset, clampPageSize } from '../common/database';

function toSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function toMoney(input: { amount: string; currency: string }): ProductModel['price'] {
  return { amount: BigInt(input.amount), currency: input.currency as CurrencyCode };
}

@Injectable()
export class ProductsService {
  constructor(
    @Inject(GetProduct) private readonly getProduct: GetProduct,
    @Inject(CreateProduct) private readonly createProductUC: CreateProduct,
    @Inject(UpdateProduct) private readonly updateProductUC: UpdateProduct,
    @Inject(PRODUCT_REPOSITORY) private readonly productRepository: ProductRepository,
    private readonly ownership: OwnershipVerifier,
    @Inject(PRODUCT_STORAGE) private readonly storage: ProductImageStorage | null,
    @Inject('PRODUCT_IDS') private readonly idGenerator: IdGenerator
  ) {}

  async getById(id: string): Promise<CatalogProduct> {
    const result = await this.productRepository.findById(id, { activeOnly: true });

    if (result.isErr()) {
      throw result.error;
    }

    return toCatalogProduct(result.value);
  }

  async create(
    request: CreateProductRequest,
    user: AuthUser,
    file?: ProductFile
  ): Promise<ProductResponse> {
    await this.ownership.verifyStoreOwnership(request.storeId, user);

    const upload = await prepareProductImage(this.storage, [], file);
    const result = await this.createProductUC.execute({
      id: this.idGenerator.generate('prod'),
      storeId: request.storeId,
      name: request.name,
      slug: toSlug(request.name),
      description: request.description,
      price: toMoney(request.price),
      compareAtPrice: request.compareAtPrice ? toMoney(request.compareAtPrice) : undefined,
      images: upload?.images ?? [],
      categoryId: request.categoryId,
      supplierId: request.supplierId,
      availability: request.availability,
      inventory: request.inventory
        ? {
            trackQuantity: request.inventory.trackQuantity,
            quantity: request.inventory.quantity ?? 0,
            lowStockThreshold: request.inventory.lowStockThreshold,
          }
        : undefined,
      variants: request.variants?.map((v) => ({
        id: this.idGenerator.generate('var'),
        name: v.name,
        sku: v.sku,
        price: v.price ? toMoney(v.price) : undefined,
        inventory: undefined,
        attributes: v.attributes,
      })),
      tags: request.tags,
      metadata: request.metadata,
    });

    if (result.isErr()) {
      await upload?.discardIfRejected?.(result.error);
      throw result.error;
    }

    return toProductResponse(result.value);
  }

  async update(
    id: string,
    request: UpdateProductRequest,
    user: AuthUser,
    file?: ProductFile
  ): Promise<ProductResponse> {
    const product = await this.getProduct.execute({ identifier: id });
    if (product.isErr()) throw product.error;
    await this.ownership.verifyStoreOwnership(product.value.storeId, user);

    const current = product.value.images;
    checkImageEdit(current, request.imageVersion, !!request.removeImage, !!file);
    const upload = await prepareProductImage(this.storage, current, file, request.removeImage);
    const input: UpdateProductInput = {
      product: product.value,
      expected: request.expected && { ...request.expected, price: toMoney(request.expected.price) },
      isActive: request.isActive,
      name: request.name,
      description: request.description,
      price: request.price ? toMoney(request.price) : undefined,
      compareAtPrice: request.compareAtPrice ? toMoney(request.compareAtPrice) : undefined,
      images: upload?.images,
      categoryId: request.categoryId,
      supplierId: request.supplierId,
      availability: request.availability,
      inventory: request.inventory,
      tags: request.tags,
      metadata: request.metadata,
    };

    const result = await this.updateProductUC.execute(input);

    if (result.isErr()) {
      await upload?.discardIfRejected?.(result.error);
      throw result.error;
    }

    return toProductResponse(result.value);
  }

  async remove(id: string, user: AuthUser): Promise<void> {
    await this.ownership.verifyProductOwnership(id, user, this.productRepository);

    const result = await this.productRepository.delete(id);

    if (result.isErr()) {
      throw result.error;
    }
  }

  async listByStore(
    storeId: string,
    options?: { offset?: number; limit?: number; categoryId?: string }
  ): Promise<ProductListResponse> {
    const { data: products, total } = await this.productRepository.findByStoreId(storeId, {
      ...options,
      activeOnly: true,
    });
    return toProductListResponse(products, total);
  }

  async search(query: ProductSearchQuery): Promise<ProductSearchResponse> {
    const offset = clampOffset(query.offset);
    const limit = clampPageSize(query.limit);
    const { data, total } = await this.productRepository.searchActive({
      q: query.q,
      storeId: query.storeId,
      categoryId: query.categoryId,
      availability: query.availability,
      minPrice: query.minPrice,
      maxPrice: query.maxPrice,
      sortBy: query.sortBy,
      sortDirection: query.sortDirection,
      offset,
      limit,
    });
    return toProductSearchResponse(data, total, offset, limit);
  }

  imageConfig() {
    return { origin: this.storage ? new URL(this.storage.publicBase).origin : null };
  }
}
