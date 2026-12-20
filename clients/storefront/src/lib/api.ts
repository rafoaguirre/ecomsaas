/**
 * Server-side API helper for fetching public data from the NestJS backend.
 * Used in React Server Components — do NOT import in client components.
 */
import 'server-only';

const API_URL =
  process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';

// ── Response types ──────────────────────────────────────────────

import type {
  StoreListResponse,
  PublicStoreResponse,
  ProductResponse,
  ProductListResponse,
  ProductSearchResponse,
} from '@ecomsaas/contracts';
export type {
  StoreSummary as StoreListItem,
  StoreListResponse,
  PublicStoreResponse,
  ProductResponse,
  ProductListResponse,
  ProductSearchResponse,
} from '@ecomsaas/contracts';
// ── Fetcher ─────────────────────────────────────────────────────

async function fetchApi<T>(path: string, opts?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...opts?.headers },
    next: { revalidate: 60 }, // ISR: refresh every 60s
  });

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

export function fetchStores(params: StoreQueryParams = {}): Promise<StoreListResponse> {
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

export function fetchStoreBySlug(slug: string): Promise<PublicStoreResponse> {
  return fetchApi<PublicStoreResponse>(`/api/v1/stores/slug/${encodeURIComponent(slug)}`);
}

// ── Product queries ─────────────────────────────────────────────

export function fetchStoreProducts(
  storeId: string,
  params: { offset?: number; limit?: number } = {}
): Promise<ProductListResponse> {
  const qs = new URLSearchParams();
  if (params.offset != null) qs.set('offset', String(params.offset));
  if (params.limit != null) qs.set('limit', String(params.limit));

  const query = qs.toString();
  return fetchApi<ProductListResponse>(
    `/api/v1/stores/${encodeURIComponent(storeId)}/products${query ? `?${query}` : ''}`
  );
}

export function fetchProduct(id: string): Promise<ProductResponse> {
  return fetchApi<ProductResponse>(`/api/v1/products/${encodeURIComponent(id)}`);
}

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
