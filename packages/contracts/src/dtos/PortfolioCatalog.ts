import type { PublicStoreResponse } from './stores/StoreResponse';
import type { ProductResponse } from './products/ProductResponse';

// The public route uses slugs for both ids. No database identifiers or raw rows cross this boundary.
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
export type CatalogStore = Pick<
  PublicStoreResponse,
  'id' | 'slug' | 'name' | 'description' | 'storeType' | 'coverImage' | 'createdAt'
> & {
  address?: Pick<PublicStoreResponse['address'], 'city' | 'province' | 'country'>;
};
export type PortfolioCatalog = { stores: CatalogStore[]; products: CatalogProduct[] };
