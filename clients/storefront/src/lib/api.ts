/**
 * Server-side API helper for fetching public data from the NestJS backend.
 * Used in React Server Components — do NOT import in client components.
 */
import 'server-only';
import { cache } from 'react';
import { publicVisitor, requirePrivate } from './portfolio/audience';
import { internal } from './portfolio/gateway';
import { serverApiOrigin } from '@ecomsaas/api-client';

const API_URL = serverApiOrigin();
const catalogSegment = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
export class ListingNotFound extends Error {}

// ── Response types ──────────────────────────────────────────────

import type {
  CatalogProduct,
  CatalogStore,
  PortfolioCatalog,
  StoreListResponse,
  PublicStoreResponse,
  ProductListResponse,
  ProductSearchResponse,
} from '@ecomsaas/contracts';
export type {
  StoreListResponse,
  PublicStoreResponse,
  ProductListResponse,
  ProductSearchResponse,
} from '@ecomsaas/contracts';
export type StoreListItem = Pick<
  CatalogStore,
  'name' | 'id' | 'description' | 'slug' | 'coverImage' | 'storeType'
>;
type Listing = Pick<StoreListResponse, 'totalCount' | 'hasMore'> & { stores: StoreListItem[] };

const catalog = cache(async (): Promise<PortfolioCatalog> => {
  const response = await internal('catalog');
  if (!response.ok) throw new Error('Portfolio catalog unavailable');
  return response.json();
});

// ── Fetcher ─────────────────────────────────────────────────────

async function fetchApi<T>(path: string, opts?: RequestInit): Promise<T> {
  await requirePrivate();
  const res = await fetch(`${API_URL}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...opts?.headers },
    cache: 'no-store', // Store visibility and reservations can change between requests.
  });

  if (res.status === 404 || res.status === 400) throw new ListingNotFound();
  if (!res.ok) {
    throw new Error(`API ${res.status}: ${res.statusText}`);
  }

  return res.json() as Promise<T>;
}

// ── Store queries ───────────────────────────────────────────────

export interface StoreQueryParams {
  q?: string;
  storeType?: string;
  sortBy?: 'name' | 'createdAt';
  sortDirection?: 'asc' | 'desc';
  offset?: number;
  limit?: number;
}

export async function fetchStores(params: StoreQueryParams = {}): Promise<Listing> {
  if (await publicVisitor()) {
    const q = params.q?.trim().toLowerCase() ?? '';
    const offset = params.offset ?? 0;
    const limit = params.limit ?? 20;
    const matches = (await catalog()).stores.filter(
      (store) =>
        (!params.storeType || store.storeType === params.storeType) &&
        store.name.toLowerCase().includes(q)
    );
    const field = params.sortBy ?? 'name';
    matches.sort(
      (a, b) => a[field].localeCompare(b[field]) * (params.sortDirection === 'desc' ? -1 : 1)
    );
    return {
      stores: matches.slice(offset, offset + limit),
      totalCount: matches.length,
      hasMore: offset + limit < matches.length,
    };
  }
  const qs = new URLSearchParams();
  if (params.q) qs.set('q', params.q);
  if (params.storeType) qs.set('storeType', params.storeType);
  if (params.sortBy) qs.set('sortBy', params.sortBy);
  if (params.sortDirection) qs.set('sortDirection', params.sortDirection);
  if (params.offset != null) qs.set('offset', String(params.offset));
  if (params.limit != null) qs.set('limit', String(params.limit));

  const query = qs.toString();
  return fetchApi<StoreListResponse>(`/api/v1/stores${query ? `?${query}` : ''}`);
}

export const fetchStoreBySlug = cache(
  async (slug: string): Promise<CatalogStore | PublicStoreResponse> => {
    if (!catalogSegment.test(slug)) throw new ListingNotFound();
    if (await publicVisitor()) {
      const store = (await catalog()).stores.find((item) => item.slug === slug);
      if (!store) throw new ListingNotFound();
      return store;
    }
    const store = await fetchApi<PublicStoreResponse>(
      `/api/v1/stores/slug/${encodeURIComponent(slug)}`
    );
    if (!store.id || !store.isActive || store.slug !== slug) throw new ListingNotFound();
    return store;
  }
);

// ── Product queries ─────────────────────────────────────────────

export async function fetchStoreProducts(
  storeId: string,
  params: { offset?: number; limit?: number } = {}
): Promise<{ products: CatalogProduct[]; totalCount: number }> {
  if (await publicVisitor()) {
    const products = (await catalog()).products.filter((item) => item.storeId === storeId);
    const offset = params.offset ?? 0;
    return {
      products: products.slice(offset, offset + (params.limit ?? products.length)),
      totalCount: products.length,
    };
  }
  const qs = new URLSearchParams();
  if (params.offset != null) qs.set('offset', String(params.offset));
  if (params.limit != null) qs.set('limit', String(params.limit));

  const query = qs.toString();
  return fetchApi<ProductListResponse>(
    `/api/v1/stores/${encodeURIComponent(storeId)}/products${query ? `?${query}` : ''}`
  );
}

async function fetchProduct(id: string, slug: string): Promise<CatalogProduct> {
  if (await publicVisitor()) {
    const product = (await catalog()).products.find(
      (item) => item.id === id && item.storeId === slug
    );
    if (!product) throw new ListingNotFound();
    return product;
  }
  return fetchApi<CatalogProduct>(`/api/v1/products/${encodeURIComponent(id)}`);
}

// Metadata and page content must use the same verified pair within a request.
export const fetchListing = cache(async (slug: string, id: string) => {
  if (!catalogSegment.test(slug) || !catalogSegment.test(id)) return null;
  try {
    const [store, product] = await Promise.all([fetchStoreBySlug(slug), fetchProduct(id, slug)]);
    if (store.slug !== slug || !store.id || product.id !== id || store.id !== product.storeId)
      return null;
    return { store, product };
  } catch (error) {
    if (error instanceof ListingNotFound) return null;
    throw error;
  }
});

export interface ProductSearchParams {
  q?: string;
  storeId?: string;
  availability?: string;
  minPrice?: number;
  maxPrice?: number;
  sortBy?: 'name' | 'price' | 'createdAt';
  sortDirection?: 'asc' | 'desc';
  offset?: number;
  limit?: number;
}

export function searchProducts(params: ProductSearchParams = {}): Promise<ProductSearchResponse> {
  const qs = new URLSearchParams();
  if (params.q) qs.set('q', params.q);
  if (params.storeId) qs.set('storeId', params.storeId);
  if (params.availability) qs.set('availability', params.availability);
  if (params.minPrice != null) qs.set('minPrice', String(params.minPrice));
  if (params.maxPrice != null) qs.set('maxPrice', String(params.maxPrice));
  if (params.sortBy) qs.set('sortBy', params.sortBy);
  if (params.sortDirection) qs.set('sortDirection', params.sortDirection);
  if (params.offset) qs.set('offset', String(params.offset));
  if (params.limit) qs.set('limit', String(params.limit));

  const query = qs.toString();
  return fetchApi<ProductSearchResponse>(`/api/v1/products${query ? `?${query}` : ''}`);
}
