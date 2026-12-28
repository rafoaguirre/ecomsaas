import type {
  PublicStoreResponse,
  StoreResponse,
  StoreSummary,
  StoreListResponse,
} from '@ecomsaas/contracts';
import type { StoreModel } from '@ecomsaas/domain';

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

// Only project-owned cover assets are eligible for public display.
function publicCover(store: StoreModel) {
  const path = asString(store.metadata.cover);
  return path === `/catalog/${store.slug}.webp` && /^[a-z0-9-]{1,64}$/.test(store.slug)
    ? { coverImage: path }
    : {};
}

export function toPublicStoreResponse(store: StoreModel): PublicStoreResponse {
  const showFullAddress = store.metadata.showFullAddress === true;
  const { city, province, country, street, street2, postalCode } = store.address;
  return {
    ...publicCover(store),
    id: store.id,
    name: store.name,
    description: store.description,
    showFullAddress,
    address: {
      city,
      province,
      country,
      ...(showFullAddress ? { street, street2, postalCode } : {}),
    },
    slug: store.slug,
    storeType: store.storeType,
    isActive: store.isActive,
    operatingHours: store.operatingHours,
    vendorName: asString(store.metadata.vendorName) ?? 'Unknown Vendor',
    createdAt: store.createdAt.toISOString(),
    updatedAt: store.updatedAt.toISOString(),
  };
}

export function toStoreResponse(store: StoreModel): StoreResponse {
  return {
    id: store.id,
    vendorProfileId: store.vendorProfileId,
    name: store.name,
    description: store.description,
    email: store.email,
    phoneNumber: store.phoneNumber,
    phoneCountryCode: store.phoneCountryCode,
    address: store.address,
    slug: store.slug,
    storeType: store.storeType,
    isActive: store.isActive,
    operatingHours: store.operatingHours,
    metadata: store.metadata,
    createdAt: store.createdAt.toISOString(),
    updatedAt: store.updatedAt.toISOString(),
    vendorName: asString(store.metadata.vendorName) ?? 'Unknown Vendor',
  };
}

export function toStoreSummary(store: StoreModel): StoreSummary {
  return {
    ...publicCover(store),
    id: store.id,
    name: store.name,
    description: store.description,
    slug: store.slug,
    storeType: store.storeType,
    isActive: store.isActive,
    vendorName: asString(store.metadata.vendorName) ?? 'Unknown Vendor',
  };
}

export function toStoreListResponse(
  stores: StoreModel[],
  total: number,
  offset: number,
  limit: number
): StoreListResponse {
  return {
    stores: stores.map(toStoreSummary),
    totalCount: total,
    hasMore: offset + limit < total,
  };
}
