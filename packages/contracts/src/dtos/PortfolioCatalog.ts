import type { PublicStoreResponse } from './stores/StoreResponse';
import type { CatalogProduct } from './products/ProductResponse';

// The guest route uses slugs as both store and product IDs.
export type CatalogStore = Pick<
  PublicStoreResponse,
  'id' | 'slug' | 'name' | 'description' | 'storeType' | 'coverImage' | 'createdAt'
> & {
  address?: Pick<PublicStoreResponse['address'], 'city' | 'province' | 'country'>;
};
export type PortfolioCatalog = { stores: CatalogStore[]; products: CatalogProduct[] };
