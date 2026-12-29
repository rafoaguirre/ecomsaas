import type { StoreModel, Result, NotFoundError } from '@ecomsaas/domain';

export interface StoreEdit {
  previous: StoreModel;
  changes: Partial<
    Pick<
      StoreModel,
      | 'name'
      | 'description'
      | 'email'
      | 'phoneNumber'
      | 'phoneCountryCode'
      | 'address'
      | 'storeType'
      | 'isActive'
      | 'operatingHours'
      | 'metadata'
    >
  >;
  /** Missing originals default to the snapshot read by the use case. */
  expected?: {
    name?: string;
    description?: string | null;
    email?: string | null;
    phoneNumber?: string | null;
    storeType?: StoreModel['storeType'];
    isActive?: boolean;
    address?: Partial<StoreModel['address']>;
    showFullAddress?: boolean;
  };
}

export interface InitialStoreRepository {
  /** Serialize setup for this owner and return their first existing or newly committed store. */
  completeInitialStore(userId: string, draft: StoreModel): Promise<StoreModel>;
}

/**
 * Repository port for Store aggregate root.
 *
 * Defines the contract for persistence operations on stores.
 * Implementations are provided in the infrastructure layer.
 */
export interface StoreRepository {
  /**
   * Find a store by its unique ID.
   *
   * @param id - Store unique identifier
   * @returns Result with StoreModel if found, NotFoundError if not found
   */
  findById(id: string): Promise<Result<StoreModel, NotFoundError>>;

  /**
   * Find a store by its slug.
   *
   * @param slug - Store slug (unique URL-safe identifier)
   * @returns Result with StoreModel if found, NotFoundError if not found
   */
  findBySlug(slug: string): Promise<Result<StoreModel, NotFoundError>>;

  /**
   * Find all stores owned by a vendor.
   *
   * @param vendorProfileId - Vendor profile unique identifier
   * @returns Array of StoreModel instances
   */
  findByVendorId(vendorProfileId: string): Promise<StoreModel[]>;

  /**
   * Find all active stores.
   *
   * @returns Array of active StoreModel instances
   */
  findActive(): Promise<StoreModel[]>;

  /**
   * Search active stores with filtering, sorting, and pagination.
   */
  searchActive(options: {
    q?: string;
    storeType?: string;
    sortBy?: string;
    sortDirection?: 'asc' | 'desc';
    offset?: number;
    limit?: number;
  }): Promise<{ data: StoreModel[]; total: number }>;

  /**
   * Save a store (create or update).
   *
   * @param store - StoreModel instance to persist
   * @param edit - Fields to persist and compare atomically, omitted when creating
   * @returns Result with saved StoreModel
   */
  save(store: StoreModel, edit?: StoreEdit): Promise<Result<StoreModel, Error>>;

  /**
   * Delete a store by ID.
   *
   * @param id - Store unique identifier
   * @returns Result with void on success
   */
  delete(id: string): Promise<Result<void, Error>>;

  /**
   * Check if a slug is already taken.
   *
   * @param slug - Store slug to check
   * @param excludeId - Optional store ID to exclude from check (for updates)
   * @returns True if slug exists, false otherwise
   */
  slugExists(slug: string, excludeId?: string): Promise<boolean>;
}
