import { ConcurrencyError, ValidationError } from '@ecomsaas/domain';
import { Inject, Injectable } from '@nestjs/common';
import type {
  StoreRepository,
  InitialStoreRepository,
  StoreEdit,
} from '@ecomsaas/application/ports';
import { NotFoundError, StoreModel, err, ok, type Result } from '@ecomsaas/domain';
import type { SupabaseClient } from '@ecomsaas/infrastructure/database';
import { SUPABASE_CLIENT } from '../../database';
import { applyPagination, asRecord } from '../../common/database';

type StoreRow = {
  id: string;
  vendor_profile_id: string;
  name: string;
  description: string | null;
  email: string | null;
  phone_number: string | null;
  phone_country_code: string | null;
  address: unknown;
  slug: string;
  store_type: string;
  is_active: boolean;
  operating_hours: unknown;
  metadata: unknown;
  created_at: string;
  updated_at: string;
  vendor_profiles?: { business_name: string | null } | { business_name: string | null }[] | null;
};

function asOperatingHours(value: unknown): StoreModel['operatingHours'] {
  return Array.isArray(value) ? (value as StoreModel['operatingHours']) : undefined;
}

function getVendorName(
  vendorProfiles:
    | { business_name: string | null }
    | { business_name: string | null }[]
    | null
    | undefined
): string | undefined {
  if (!vendorProfiles) {
    return undefined;
  }

  if (Array.isArray(vendorProfiles)) {
    return vendorProfiles[0]?.business_name ?? undefined;
  }

  return vendorProfiles.business_name ?? undefined;
}

const settingsColumns = {
  name: 'name',
  description: 'description',
  email: 'email',
  phoneNumber: 'phone_number',
  phoneCountryCode: 'phone_country_code',
  address: 'address',
  storeType: 'store_type',
  isActive: 'is_active',
  operatingHours: 'operating_hours',
} as const satisfies Record<Exclude<keyof StoreEdit['changes'], 'metadata'>, keyof StoreRow>;

function settingsPatch(store: StoreModel, { previous, changes, expected }: StoreEdit) {
  const originals: Record<string, unknown> = expected ?? {};
  const baseline: Record<string, unknown> = {};
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(settingsColumns) as (keyof typeof settingsColumns)[]) {
    if (changes[key] === undefined) continue;
    const column = settingsColumns[key];
    patch[column] = store[key];
    baseline[column] = key in originals ? originals[key] : (previous[key] ?? null);
  }
  // vendorName comes from the joined profile, even if the client echoes it back.
  const metadata = { ...changes.metadata };
  delete metadata.vendorName;
  const keys = Object.keys(metadata);
  if (keys.length) patch.metadata = metadata;
  // Publishing an address and changing it depend on the same reviewed pair.
  // Hiding it remains possible even if the address has changed.
  if (metadata.showFullAddress === true) baseline.address = expected?.address ?? previous.address;
  if (changes.address && !keys.includes('showFullAddress')) keys.push('showFullAddress');
  if (keys.length) {
    const saved: Record<string, unknown> = {
      ...previous.metadata,
      showFullAddress: expected?.showFullAddress ?? previous.metadata.showFullAddress === true,
    };
    baseline.metadata = Object.fromEntries(keys.map((key) => [key, saved[key] ?? null]));
  }
  return { p_changes: patch, p_expected: baseline };
}

@Injectable()
export class SupabaseStoreRepository implements StoreRepository, InitialStoreRepository {
  constructor(@Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient) {}

  async findById(id: string): Promise<Result<StoreModel, NotFoundError>> {
    const { data, error } = await this.supabase
      .from('stores')
      .select('*, vendor_profiles!inner(business_name)')
      .eq('id', id)
      .limit(1)
      .maybeSingle<StoreRow>();

    if (error) {
      throw new Error(`Failed to query store by id: ${error.message}`);
    }

    if (!data) {
      return err(new NotFoundError('Store', id));
    }

    return ok(this.toStoreModel(data));
  }

  async findBySlug(slug: string): Promise<Result<StoreModel, NotFoundError>> {
    const { data, error } = await this.supabase
      .from('stores')
      .select('*, vendor_profiles!inner(business_name)')
      .eq('slug', slug)
      .limit(1)
      .maybeSingle<StoreRow>();

    if (error) {
      throw new Error(`Failed to query store by slug: ${error.message}`);
    }

    if (!data) {
      return err(new NotFoundError('Store', slug));
    }

    return ok(this.toStoreModel(data));
  }

  async findByVendorId(vendorProfileId: string): Promise<StoreModel[]> {
    const { data, error } = await this.supabase
      .from('stores')
      .select('*, vendor_profiles!inner(business_name)')
      .eq('vendor_profile_id', vendorProfileId)
      .order('created_at', { ascending: false })
      .returns<StoreRow[]>();

    if (error) {
      throw new Error(`Failed to list stores by vendor id: ${error.message}`);
    }

    return (data ?? []).map((row) => this.toStoreModel(row));
  }

  async findActive(): Promise<StoreModel[]> {
    const { data, error } = await this.supabase
      .from('stores')
      .select('*, vendor_profiles!inner(business_name)')
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .limit(100)
      .returns<StoreRow[]>();

    if (error) {
      throw new Error(`Failed to list active stores: ${error.message}`);
    }

    return (data ?? []).map((row) => this.toStoreModel(row));
  }

  async searchActive(options: {
    q?: string;
    storeType?: string;
    sortBy?: string;
    sortDirection?: 'asc' | 'desc';
    offset?: number;
    limit?: number;
  }): Promise<{ data: StoreModel[]; total: number }> {
    let query = this.supabase
      .from('stores')
      .select('*, vendor_profiles!inner(business_name)', { count: 'exact' })
      .eq('is_active', true);

    if (options.q) {
      const escaped = options.q.replace(/[%_\\]/g, '\\$&');
      query = query.ilike('name', `%${escaped}%`);
    }

    if (options.storeType) {
      query = query.eq('store_type', options.storeType);
    }

    const sortField = options.sortBy === 'name' ? 'name' : 'created_at';
    query = query.order(sortField, { ascending: options.sortDirection === 'asc' });

    ({ query } = applyPagination(query, {
      offset: options.offset,
      limit: options.limit,
    }));

    const { data, error, count } = await query.returns<StoreRow[]>();

    if (error) {
      throw new Error(`Failed to search stores: ${error.message}`);
    }

    return {
      data: (data ?? []).map((row) => this.toStoreModel(row)),
      total: count ?? 0,
    };
  }

  private payload(store: StoreModel) {
    return {
      id: store.id,
      vendor_profile_id: store.vendorProfileId,
      name: store.name,
      description: store.description ?? null,
      email: store.email ?? null,
      phone_number: store.phoneNumber ?? null,
      phone_country_code: store.phoneCountryCode ?? null,
      address: store.address,
      slug: store.slug,
      store_type: store.storeType,
      is_active: store.isActive,
      operating_hours: store.operatingHours ?? null,
      metadata: store.metadata,
      created_at: store.createdAt.toISOString(),
      updated_at: store.updatedAt.toISOString(),
    };
  }

  async completeInitialStore(userId: string, draft: StoreModel) {
    const { data, error } = await this.supabase
      .rpc('complete_initial_store', {
        p_user_id: userId,
        p_store: this.payload(draft),
      })
      .single<StoreRow>();
    if (error?.code === '23505')
      throw new ValidationError('Store slug is already in use', { field: 'slug' });
    if (error?.code === '40001')
      throw new ConcurrencyError('Check your existing store before continuing.');
    if (error || !data || data.vendor_profile_id !== draft.vendorProfileId)
      throw new Error('Could not confirm initial store setup');
    return this.toStoreModel(data);
  }

  async save(store: StoreModel, edit?: StoreEdit): Promise<Result<StoreModel, Error>> {
    const patch = edit && settingsPatch(store, edit);
    if (edit && patch && !Object.keys(patch.p_changes).length) return ok(edit.previous);
    const write = patch
      ? this.supabase.rpc('edit_store_settings', {
          p_id: store.id,
          p_vendor_profile_id: store.vendorProfileId,
          ...patch,
        })
      : this.supabase.from('stores').insert(this.payload(store));
    const { data, error } = await write
      .select('*, vendor_profiles!inner(business_name)')
      .single<StoreRow>();

    if (error?.code === 'PT409')
      return err(new ConcurrencyError('Store changed. Reload before saving.'));
    if (error?.code === '23505') return err(new ConcurrencyError('Record already exists'));
    if (error || !data)
      return err(new Error(`Failed to save store: ${error?.message ?? 'no result'}`));
    return ok(this.toStoreModel(data));
  }

  async delete(id: string): Promise<Result<void, Error>> {
    const { error } = await this.supabase.from('stores').update({ is_active: false }).eq('id', id);

    if (error) {
      return err(new Error(`Failed to delete store: ${error.message}`));
    }

    return ok(undefined);
  }

  async slugExists(slug: string, excludeId?: string): Promise<boolean> {
    let query = this.supabase.from('stores').select('id').eq('slug', slug).limit(1);

    if (excludeId) {
      query = query.neq('id', excludeId);
    }

    const { data, error } = await query.returns<{ id: string }[]>();

    if (error) {
      throw new Error(`Failed to check store slug uniqueness: ${error.message}`);
    }

    return (data ?? []).length > 0;
  }

  private toStoreModel(row: StoreRow): StoreModel {
    const metadata = asRecord(row.metadata);
    const vendorName = getVendorName(row.vendor_profiles);

    return StoreModel.fromData({
      id: row.id,
      vendorProfileId: row.vendor_profile_id,
      name: row.name,
      description: row.description ?? undefined,
      email: row.email ?? undefined,
      phoneNumber: row.phone_number ?? undefined,
      phoneCountryCode: row.phone_country_code ?? undefined,
      address: asRecord(row.address) as unknown as StoreModel['address'],
      slug: row.slug,
      storeType: row.store_type as StoreModel['storeType'],
      isActive: row.is_active,
      operatingHours: asOperatingHours(row.operating_hours),
      metadata: vendorName ? { ...metadata, vendorName } : metadata,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    });
  }
}
