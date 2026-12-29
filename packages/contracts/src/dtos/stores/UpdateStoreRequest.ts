import type { StoreType } from '@ecomsaas/domain/enums';
import type { Address, OperatingHours } from '@ecomsaas/domain/value-objects';

/**
 * Update store request
 */
export interface UpdateStoreRequest {
  /** Original values from the vendor form for the fields being changed. */
  expected?: {
    name?: string;
    description?: string | null;
    email?: string | null;
    phoneNumber?: string | null;
    storeType?: StoreType;
    isActive?: boolean;
    address?: Partial<Address>;
    showFullAddress?: boolean;
  };
  name?: string;
  description?: string;
  email?: string;
  phoneNumber?: string;
  phoneCountryCode?: string;
  address?: Address;
  storeType?: StoreType;
  isActive?: boolean;
  operatingHours?: OperatingHours[];
  metadata?: Record<string, unknown>;
}
