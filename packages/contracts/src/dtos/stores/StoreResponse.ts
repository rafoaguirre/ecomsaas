import type { StoreType } from '@ecomsaas/domain/enums';
import type { Address, OperatingHours } from '@ecomsaas/domain/value-objects';

/**
 * Public store response — safe for unauthenticated callers.
 * Excludes sensitive fields: vendorProfileId, email, phone, metadata.
 */
export interface PublicStoreResponse {
  /** Optional bundled storefront asset. */
  coverImage?: string;
  id: string;
  name: string;
  description?: string;
  address: Pick<Address, 'city' | 'province' | 'country'> &
    Partial<Pick<Address, 'street' | 'street2' | 'postalCode'>>;
  showFullAddress: boolean;
  slug: string;
  storeType: StoreType;
  isActive: boolean;
  operatingHours?: OperatingHours[];
  vendorName: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Full store response — returned to authenticated owner/admin only.
 */
export interface StoreResponse {
  id: string;
  vendorProfileId: string;
  name: string;
  description?: string;
  email?: string;
  phoneNumber?: string;
  phoneCountryCode?: string;
  address: Address;
  slug: string;
  storeType: StoreType;
  isActive: boolean;
  operatingHours?: OperatingHours[];
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  vendorName: string;
  productCount?: number;
  orderCount?: number;
}

/**
 * Store summary for lists / marketplace
 */
export interface StoreSummary {
  /** Optional bundled storefront asset. */
  coverImage?: string;
  id: string;
  name: string;
  description?: string;
  slug: string;
  storeType: StoreType;
  isActive: boolean;
  vendorName: string;
}
