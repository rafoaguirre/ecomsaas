import { stockLevel } from '@ecomsaas/domain';
import type { LowStockAlertSource, LowStockAlertStore } from '@ecomsaas/application/ports';
import type { SupabaseClient } from '../database';

type ProfileJoin =
  | {
      email: string | null;
      full_name: string | null;
      preferences: unknown;
    }
  | {
      email: string | null;
      full_name: string | null;
      preferences: unknown;
    }[]
  | null;

type VendorProfileJoin =
  | {
      business_name: string | null;
      profiles?: ProfileJoin;
    }
  | {
      business_name: string | null;
      profiles?: ProfileJoin;
    }[]
  | null;

type StoreJoin =
  | {
      id: string;
      name: string;
      slug: string;
      email: string | null;
      is_active: boolean;
      vendor_profiles?: VendorProfileJoin;
    }
  | {
      id: string;
      name: string;
      slug: string;
      email: string | null;
      is_active: boolean;
      vendor_profiles?: VendorProfileJoin;
    }[]
  | null;

type ProductRow = {
  id: string;
  name: string;
  slug: string;
  inventory: unknown;
  stores: StoreJoin;
};

type MutableLowStockAlertStore = {
  storeId: string;
  storeName: string;
  storeSlug: string;
  alertsEnabled: boolean;
  recipientEmail?: string;
  recipientName?: string;
  vendorName?: string;
  products: Array<LowStockAlertStore['products'][number]>;
};

export class SupabaseLowStockAlertSource implements LowStockAlertSource {
  constructor(private readonly supabase: SupabaseClient) {}

  async findStoresNeedingAlerts(input: { threshold: number }): Promise<LowStockAlertStore[]> {
    const byStore = new Map<string, MutableLowStockAlertStore>();

    for await (const row of this.activeProducts()) {
      const store = getStore(row.stores);
      if (!store || !store.is_active) {
        continue;
      }

      const inventory = getLowStockInventory(row.inventory, input.threshold);
      if (!inventory) {
        continue;
      }

      const vendorProfile = getVendorProfile(store.vendor_profiles);
      const profile = getProfile(vendorProfile?.profiles);
      const vendorName = vendorProfile?.business_name ?? undefined;
      const recipientEmail = store.email?.trim() || profile?.email?.trim() || undefined;
      const recipientName = profile?.full_name?.trim() || vendorName || store.name;
      const alertsEnabled = getOperationalAlertsEnabled(profile?.preferences);
      const entry = byStore.get(store.id) ?? {
        storeId: store.id,
        storeName: store.name,
        storeSlug: store.slug,
        alertsEnabled,
        recipientEmail,
        recipientName,
        vendorName,
        products: [],
      };

      entry.products.push({
        productId: row.id,
        productName: row.name,
        productSlug: row.slug,
        quantity: inventory.quantity,
        threshold: inventory.threshold,
      });

      byStore.set(store.id, entry);
    }

    return [...byStore.values()]
      .map((store) => ({
        ...store,
        products: [...store.products].sort((left, right) => left.quantity - right.quantity),
      }))
      .sort((left, right) => left.storeName.localeCompare(right.storeName));
  }

  private async *activeProducts(): AsyncGenerator<ProductRow> {
    let afterId: string | undefined;
    while (true) {
      const query = this.supabase
        .from('products')
        .select(
          'id, name, slug, inventory, stores!inner(id, name, slug, email, is_active, vendor_profiles!inner(business_name, profiles!inner(email, full_name, preferences)))'
        )
        .eq('is_active', true)
        .not('inventory', 'is', null)
        .order('id', { ascending: true })
        .limit(500);
      if (afterId) query.gt('id', afterId);
      const { data, error } = await query.returns<ProductRow[]>();
      if (error) throw new Error(`Failed to query low-stock products: ${error.message}`);
      // A deployment can cap the response below the requested page size.
      // Only an empty page means that every product has been considered.
      const last = data?.at(-1);
      if (!data || !last) return;
      yield* data;
      afterId = last.id;
    }
  }
}

function getStore(value: StoreJoin) {
  if (!value) {
    return null;
  }

  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function getVendorProfile(value: VendorProfileJoin | undefined) {
  if (!value) {
    return undefined;
  }

  if (Array.isArray(value)) {
    return value[0] ?? undefined;
  }

  return value;
}

function getProfile(value: ProfileJoin | undefined) {
  if (!value) {
    return undefined;
  }

  if (Array.isArray(value)) {
    return value[0] ?? undefined;
  }

  return value;
}

function getOperationalAlertsEnabled(preferences: unknown): boolean {
  if (!preferences || typeof preferences !== 'object') {
    return true;
  }

  const record = preferences as Record<string, unknown>;
  const value = record['operationalAlerts'];
  return typeof value === 'boolean' ? value : true;
}

function getLowStockInventory(
  value: unknown,
  defaultThreshold: number
): { quantity: number; threshold: number } | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  if (record['trackQuantity'] !== true) {
    return null;
  }

  const quantity = asNumber(record['quantity']);
  if (quantity === null || quantity < 0) {
    return null;
  }

  const configuredThreshold = asNumber(record['lowStockThreshold']);
  const threshold =
    configuredThreshold !== null && configuredThreshold >= 0
      ? configuredThreshold
      : defaultThreshold;

  // Alerts include depleted products. The catalog badge only shows low stock.
  if (stockLevel(quantity, threshold) === 'normal') {
    return null;
  }

  return { quantity, threshold };
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}
