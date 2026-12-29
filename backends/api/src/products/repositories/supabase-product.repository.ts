import { Inject, Injectable } from '@nestjs/common';
import type {
  ProductRepository,
  ProductEdits,
  ProductEditBaseline,
} from '@ecomsaas/application/ports';
import {
  ConcurrencyError,
  ValidationError,
  NotFoundError,
  ProductModel,
  err,
  ok,
  type Result,
} from '@ecomsaas/domain';
import type { CurrencyCode } from '@ecomsaas/domain';
import type { SupabaseClient } from '@ecomsaas/infrastructure/database';
import { SUPABASE_CLIENT } from '../../database';
import { applyPagination, asRecord, type PaginationOptions } from '../../common/database';

type ProductRow = {
  id: string;
  store_id: string;
  is_active?: boolean;
  name: string;
  slug: string;
  description: string | null;
  price_amount: number | string;
  price_currency: string;
  compare_at_price_amount: number | string | null;
  compare_at_price_currency: string | null;
  images: unknown;
  category_id: string | null;
  supplier_id: string | null;
  availability: string;
  inventory: unknown | null;
  variants: unknown | null;
  tags: string[];
  metadata: unknown;
  created_at: string;
  updated_at: string;
};

// Typed rejections are safe to compensate. A transport failure can leave
// the outcome unknown, so keep it distinct from a rejected write.
function catalogWriteError(code?: string) {
  if (code === '23505') return new ValidationError('Product already exists.');
  if (code === '22P02') return new ValidationError('Invalid product details.');
  return new Error('Product save failed');
}

@Injectable()
export class SupabaseProductRepository implements ProductRepository {
  constructor(@Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient) {}

  async findActiveByIds(storeId: string, ids: string[]) {
    const { data, error } = await this.supabase
      .from('products')
      .select('*, stores!inner(is_active)')
      .eq('store_id', storeId)
      .eq('stores.is_active', true)
      .eq('is_active', true)
      .in('id', ids)
      .returns<ProductRow[]>();
    if (error) throw new Error('Catalog lookup failed', { cause: error });
    return (data ?? []).map((row) => this.toProductModel(row));
  }
  async findById(
    id: string,
    options?: { activeOnly?: boolean }
  ): Promise<Result<ProductModel, NotFoundError>> {
    const { data, error } = await this.supabase
      .from(options?.activeOnly ? 'catalog_products_v1' : 'products')
      .select('*')
      .eq('id', id)
      .limit(1)
      .maybeSingle<ProductRow>();

    if (error) {
      throw new Error(`Failed to query product by id: ${error.message}`);
    }

    if (!data) {
      return err(new NotFoundError('Product', id));
    }

    return ok(this.toProductModel(data));
  }

  async findBySlug(storeId: string, slug: string): Promise<Result<ProductModel, NotFoundError>> {
    const { data, error } = await this.supabase
      .from('products')
      .select('*')
      .eq('store_id', storeId)
      .eq('slug', slug)
      .limit(1)
      .maybeSingle<ProductRow>();

    if (error) {
      throw new Error(`Failed to query product by slug: ${error.message}`);
    }

    if (!data) {
      return err(new NotFoundError('Product', slug));
    }

    return ok(this.toProductModel(data));
  }

  async findByStoreId(
    storeId: string,
    options?: PaginationOptions & { categoryId?: string; activeOnly?: boolean }
  ): Promise<{ data: ProductModel[]; total: number }> {
    let query = this.supabase
      .from(options?.activeOnly ? 'catalog_products_v1' : 'products')
      .select('*', { count: 'exact' })
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .order('id');

    if (options?.categoryId) {
      query = query.eq('category_id', options.categoryId);
    }

    if (options) {
      ({ query } = applyPagination(query, options));
    }

    const { data, error, count } = await query.returns<ProductRow[]>();

    if (error?.code === 'PGRST103' && (options?.offset ?? 0) > 0) {
      // PostgREST omits the count on an out-of-range page. Reuse the same
      // visibility and category filters to recover it without returning rows.
      const first = await query.range(0, 0).returns<ProductRow[]>();
      if (first.error) throw new Error(`Failed to count products by store: ${first.error.message}`);
      return { data: [], total: first.count ?? 0 };
    }

    if (error) {
      throw new Error(`Failed to list products by store: ${error.message}`);
    }

    return {
      data: (data ?? []).map((row) => this.toProductModel(row)),
      total: count ?? 0,
    };
  }

  async findByCategoryId(categoryId: string, options?: PaginationOptions): Promise<ProductModel[]> {
    let query = this.supabase
      .from('products')
      .select('*')
      .eq('category_id', categoryId)
      .order('created_at', { ascending: false });

    if (options) {
      ({ query } = applyPagination(query, options));
    }

    const { data, error } = await query.returns<ProductRow[]>();

    if (error) {
      throw new Error(`Failed to list products by category: ${error.message}`);
    }

    return (data ?? []).map((row) => this.toProductModel(row));
  }

  async searchActive(options: {
    q?: string;
    storeId?: string;
    categoryId?: string;
    availability?: string;
    minPrice?: number;
    maxPrice?: number;
    sortBy?: string;
    sortDirection?: 'asc' | 'desc';
    offset?: number;
    limit?: number;
  }): Promise<{ data: ProductModel[]; total: number }> {
    let query = this.supabase.from('catalog_products_v1').select('*', { count: 'exact' });

    if (options.q) {
      const escaped = options.q.replace(/[%_\\]/g, '\\$&');
      query = query.ilike('name', `%${escaped}%`);
    }

    if (options.storeId) {
      query = query.eq('store_id', options.storeId);
    }

    if (options.categoryId) {
      query = query.eq('category_id', options.categoryId);
    }

    if (options.availability) {
      query = query.eq('availability', options.availability);
    }

    if (options.minPrice !== undefined) {
      query = query.gte('price_amount', options.minPrice.toString());
    }

    if (options.maxPrice !== undefined) {
      query = query.lte('price_amount', options.maxPrice.toString());
    }

    const sortFieldMap: Record<string, string> = {
      name: 'name',
      price: 'price_amount',
      createdAt: 'created_at',
    };
    const sortField = sortFieldMap[options.sortBy ?? ''] ?? 'created_at';
    query = query.order(sortField, { ascending: options.sortDirection === 'asc' }).order('id');

    ({ query } = applyPagination(query, {
      offset: options.offset,
      limit: options.limit,
    }));

    const { data, error, count } = await query.returns<ProductRow[]>();

    if (error) {
      throw new Error(`Failed to search products: ${error.message}`);
    }

    return {
      data: (data ?? []).map((row) => this.toProductModel(row)),
      total: count ?? 0,
    };
  }

  private payload(product: ProductModel) {
    const payload = {
      id: product.id,
      store_id: product.storeId,
      name: product.name,
      slug: product.slug,
      description: product.description ?? null,
      price_amount: product.price.amount.toString(),
      price_currency: product.price.currency,
      compare_at_price_amount: product.compareAtPrice?.amount.toString() ?? null,
      compare_at_price_currency: product.compareAtPrice?.currency ?? null,
      images: product.images,
      category_id: product.categoryId ?? null,
      supplier_id: product.supplierId ?? null,
      availability: product.availability,
      inventory: product.inventory ?? null,
      variants: product.variants ?? null,
      tags: product.tags,
      metadata: product.metadata,
      created_at: product.createdAt.toISOString(),
      updated_at: product.updatedAt.toISOString(),
    };

    return payload;
  }
  async updateCatalog(
    previous: ProductModel,
    changes: ProductEdits,
    baseline?: ProductEditBaseline
  ): Promise<Result<ProductModel, Error>> {
    const patch = {
      name: changes.name,
      description: changes.description,
      price_amount: changes.price?.amount.toString(),
      price_currency: changes.price?.currency,
      compare_at_price_amount: changes.compareAtPrice?.amount.toString(),
      compare_at_price_currency: changes.compareAtPrice?.currency,
      images: changes.images,
      category_id: changes.categoryId,
      supplier_id: changes.supplierId,
      availability: changes.availability,
      inventory: changes.inventory,
      tags: changes.tags,
      metadata: changes.metadata,
      is_active: changes.isActive,
    };
    const original = {
      ...this.payload(previous),
      is_active: previous.isActive,
      ...(baseline && {
        name: baseline.name,
        description: baseline.description,
        price_amount: baseline.price.amount.toString(),
        price_currency: baseline.price.currency,
        tags: baseline.tags,
        availability: baseline.availability,
        is_active: baseline.isActive,
        ...(baseline.inventory !== undefined && { inventory: baseline.inventory }),
      }),
    };
    const keys = (Object.keys(patch) as (keyof typeof patch)[]).filter(
      (k) => patch[k] !== undefined
    );
    if (!keys.length) return ok(previous);
    const { data, error } = await this.supabase
      .rpc('edit_catalog_product', {
        p_id: previous.id,
        p_store_id: previous.storeId,
        p_expected: Object.fromEntries(keys.map((k) => [k, original[k]])),
        p_changes: Object.fromEntries(keys.map((k) => [k, patch[k]])),
      })
      .single<ProductRow>();
    if (error?.code === '40001') return err(new ConcurrencyError('Product changed during editing'));
    if (error || !data) return err(catalogWriteError(error?.code));
    return ok(this.toProductModel(data));
  }
  async save(product: ProductModel): Promise<Result<ProductModel, Error>> {
    const { data, error } = await this.supabase
      .from('products')
      .insert(this.payload(product))
      .select('*')
      .limit(1)
      .single<ProductRow>();

    if (error || !data) return err(catalogWriteError(error?.code));

    return ok(this.toProductModel(data));
  }

  async delete(id: string): Promise<Result<void, Error>> {
    const { error } = await this.supabase
      .from('products')
      .update({ is_active: false })
      .eq('id', id);

    if (error) {
      return err(new Error(`Failed to delete product: ${error.message}`));
    }

    return ok(undefined);
  }

  async slugExists(storeId: string, slug: string, excludeId?: string): Promise<boolean> {
    let query = this.supabase
      .from('products')
      .select('id')
      .eq('store_id', storeId)
      .eq('slug', slug)
      .limit(1);

    if (excludeId) {
      query = query.neq('id', excludeId);
    }

    const { data, error } = await query.returns<{ id: string }[]>();

    if (error) {
      throw new Error(`Failed to check product slug uniqueness: ${error.message}`);
    }

    return (data ?? []).length > 0;
  }

  async reserveStock(
    items: Array<{ productId: string; quantity: number }>
  ): Promise<Result<void, Error>> {
    const payload = items.map((i) => ({
      product_id: i.productId,
      quantity: i.quantity,
    }));

    const { error } = await this.supabase.rpc('reserve_stock_batch', {
      p_items: payload,
    });

    if (error) {
      return err(new Error(`Stock reservation failed: ${error.message}`));
    }

    return ok(undefined);
  }

  private toProductModel(row: ProductRow): ProductModel {
    const compareAtPrice =
      row.compare_at_price_amount != null && row.compare_at_price_currency
        ? {
            amount: BigInt(row.compare_at_price_amount),
            currency: row.compare_at_price_currency as CurrencyCode,
          }
        : undefined;

    return ProductModel.fromData({
      id: row.id,
      storeId: row.store_id,
      isActive: row.is_active ?? true,
      name: row.name,
      slug: row.slug,
      description: row.description ?? undefined,
      price: { amount: BigInt(row.price_amount), currency: row.price_currency as CurrencyCode },
      compareAtPrice,
      images: Array.isArray(row.images) ? (row.images as ProductModel['images']) : [],
      categoryId: row.category_id ?? undefined,
      supplierId: row.supplier_id ?? undefined,
      availability: row.availability as ProductModel['availability'],
      inventory: row.inventory as ProductModel['inventory'],
      variants: Array.isArray(row.variants)
        ? (row.variants as ProductModel['variants'])
        : undefined,
      tags: row.tags ?? [],
      metadata: asRecord(row.metadata),
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    });
  }
}
